"""Resultados sintéticos da busca. Não exige rede, modelos ou dados da campanha."""

import json
import unittest

from search_delta import analyze, signals


def call(query, text="", **kwargs):
    return dict(command="search", args=dict(query=query, **kwargs), success=True, text=text)


def question(*calls, reply="UNKNOWN"):
    return dict(
        kind="turn", status="completed", id="q", memoryToolCalls=list(calls), modelReply=reply
    )


def measured(*calls):
    return signals([question(*calls)])


class TestSearchDelta(unittest.TestCase):
    def test_second_query_counts_words_and_preserves_quotes(self):
        a = call('Farmer "local market"')
        self.assertEqual(measured(a)["words"], [3])
        self.assertIsNone(measured(a)["second"])
        self.assertEqual(measured(a, call("Farmer market"))["second"], "shorter")
        self.assertEqual(measured(a, call("farmer local market"))["second"], "different")
        self.assertEqual(measured(a, call("same size is different"))["second"], "different")
        self.assertEqual(measured(a, call(' FARMER  "local market"', limit=20))["second"], "same")

    def test_filter_changes_and_json_queries(self):
        a = call("sales", types=["agent", "person"])
        b = dict(a, args=json.dumps({"query": "sales", "types": "PERSON,agent"}))
        self.assertEqual(measured(a, b)["second"], "same")
        self.assertEqual(measured(a, call("sales"))["second"], "filters")
        self.assertEqual(measured(a, call("sales", to="2026-12-01"))["second"], "filters")
        self.assertEqual(measured(call(123), call("123"))["second"], "same")

    def test_only_current_and_no_false_positive_from_preview(self):
        reword = " The same thing may be written another way (a name, a number, another word): try one other wording before you say it is not in memory."
        lines = [
            "The only match is the message you are answering.",
            "The only match is what you said since the message you are answering.",
            "The only matches are what you said since the message you are answering.",
            "The only matches are the message you are answering and what you said since.",
            "No entry before this message has any of these words.",
            "#76 [2026-03-01 14:00 Sun] person: The only match is the message you are answering.",
        ]
        report = measured(*(call("sample", line + reword) for line in lines))
        self.assertEqual(report["warned"], 5)
        self.assertEqual(report["reword"], 5)
        self.assertEqual(report["onlyCurrent"], 4)
        self.assertEqual(report["onlyMessage"], 1)
        self.assertEqual(report["onlySaid"], 2)
        self.assertEqual(report["onlyBoth"], 1)

    def test_multiple_hints_on_single_result(self):
        partial = (
            "5 more entries have only some of these words, not counting the message you are "
            "answering or what you said since. Before you add up, count or say this is all, "
            "search for fewer words to see them."
        )
        outside = (
            "2 more entries match outside these filters. Before you add up, count or say this "
            "is all, search without them to see whether they belong."
        )
        clipped = (
            "1 more match is not shown. Before you add up, count or say this is all, see them too. "
            "Search for fewer words at a time, or add a period (from, to) or types."
        )
        repeated = (
            "Without these filters, 4 entries match. Search again without them, or with others."
        )
        r = measured(
            call("a", clipped + "\n" + partial + "\n" + outside),
            call("b", repeated),
            call("c", "Search for fewer words at a time."),
            call("d", "Memory search for words: 1 match."),
        )
        self.assertTrue(r["firstWarned"])
        self.assertEqual(r["searches"], 4)
        self.assertEqual(r["warned"], 3)
        self.assertEqual(r["sumCheck"], 1)
        self.assertEqual(r["unfilter"], 2)
        self.assertEqual(r["fewer"], 2)

    def test_failure_counted_separately_and_no_private_content(self):
        private = "Texto-privado-ficticio"
        result = analyze(
            [
                dict(kind="recall", id="r1", tool="search", args=dict(query=private)),
                question(
                    dict(call(private), command="open"),
                    call(private, private),
                    dict(
                        command="search",
                        args="{",
                        success=False,
                        text="Search for fewer words at a time.",
                    ),
                    dict(call(private), command="timeline"),
                    reply=private,
                ),
            ],
            dict(source=private, abstention=False),
        )
        self.assertNotIn(private, json.dumps(result))
        self.assertEqual(result["searches"], 2)
        self.assertEqual(result["searchOK"], 1)
        self.assertEqual(result["words"], [1, None])
        self.assertEqual(result["second"], "invalid")
        self.assertFalse(result["warned"])
        self.assertIsNone(result["partialTotal"])

    def test_literal_abstention_and_incomplete_results(self):
        ref = dict(source="x", abstention=True)
        result = analyze([question(reply="  Unknown. ")], ref)
        self.assertTrue(result["abstention"])
        self.assertTrue(result["unknown"])
        self.assertFalse(result["firstWarned"])
        self.assertFalse(analyze([question(reply="Not found")], ref)["unknown"])
        for rows in ([], [question(), question()], [dict(question(), status="interrupted")]):
            with self.assertRaises(ValueError):
                analyze(rows, ref)

    def test_reject_projected_trace_or_text_in_exported_flag(self):
        with self.assertRaises(ValueError):
            measured(dict(command="search", success=True))
        with self.assertRaises(ValueError):
            analyze([question()], dict(source="x", abstention="private"))

    def test_known_subtotals_are_review_flags(self):
        for source, flagged, unflagged in (
            (
                "lme-bc149d6b",
                ("50lbs.", "20 pounds"),
                ("70 lb", "50 pounds plus 20 pounds", "Unknown"),
            ),
            ("lme-2b8f3739", ("$150", "$270.00", "345 USD", "375"), ("$495", "at least $120")),
        ):
            ref = dict(source=source, abstention=False)
            for reply in flagged:
                self.assertTrue(analyze([question(reply=reply)], ref)["partialTotal"])
            for reply in unflagged:
                self.assertFalse(analyze([question(reply=reply)], ref)["partialTotal"])


if __name__ == "__main__":
    unittest.main()
