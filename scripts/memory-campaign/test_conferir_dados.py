"""Casos sintéticos em memória. Os únicos arquivos lidos são os três da referência."""

from contextlib import redirect_stderr, redirect_stdout
import gzip
from io import StringIO
import json
import unittest
from unittest.mock import patch

import conferir_dados as audit
from extrair import duplicates
from real_export import sanitized
from search_delta import signals
from test_real_export import fixture, call, end


def sample(group="curta"):
    return dict(
        block=group,
        items=[],
        startedMs=1798321200000,
        endedMs=1798321201000,
        exit=0,
        alerts429=0,
        duplicate=duplicates([]),
        search=signals([]),
    )


def marked(group, key, item, **kw):
    result = sample(group)
    result.update(
        posicao=key,
        items=[dict(n=1, probe=False, ok=True, review=False, stage=None, **item)],
        correct=1,
        tasks=1,
        probeCorrect=0,
        probeTasks=0,
        **kw,
    )
    return result


class Audit(unittest.TestCase):
    def setUp(self):
        self.data = {"pre-l": sanitized(fixture(call(), end()))}
        self.notes = {"pre-l": sample()}

    def run_check(self, *, payload=None, notes=None, tamper=None):
        files = {
            audit.DATA: gzip.compress(json.dumps(self.data).encode(), mtime=0)
            if payload is None
            else payload,
            audit.NOTES: json.dumps(self.notes).encode() if notes is None else notes,
        }

        def read(folder, name):
            if folder == audit.REFERENCE:
                return b"changed" if name == tamper else (folder / name).read_bytes()
            return files[name]

        err = StringIO()
        out = StringIO()
        with (
            patch.object(audit, "_read", side_effect=read),
            redirect_stderr(err),
            redirect_stdout(out),
        ):
            code = audit.main(["private-directory"])
        self.assertNotIn("private-directory", err.getvalue())
        self.assertNotIn("Traceback", err.getvalue())
        return code, err.getvalue(), out.getvalue()

    def rejected(self, filename, **kwargs):
        code, err, out = self.run_check(**kwargs)
        self.assertEqual(code, 1)
        self.assertEqual(out, "")
        self.assertTrue(err.startswith(filename + " · "))
        self.assertEqual(len(err.splitlines()), 1)
        return err

    def test_references_and_pair(self):
        self.assertIsNone(audit.verify(audit.REFERENCE))
        for file in audit.DIGESTS:
            self.assertIn("hash da referência", self.rejected(file, tamper=file))
        self.assertEqual(self.run_check()[:2], (0, ""))

    def test_closed_names_and_diagnostics(self):
        for name in ("pre-p", "pre-h", "s-l-b-1-quadros-b", "s-r2-l-c-1-job-ficha-b"):
            self.assertEqual(audit._group(name), "curta")
        cases = {
            "r2-l-b-1-quadros-a": dict(
                sample("pressao"),
                missingReads=["q03", "q04"],
                directTokens=2,
                confirmedAfterOpen={"q20": 800},
            ),
            "a-s-3-marca-b": marked(
                "marca",
                "a-s-3-marca-b",
                dict(id="marca"),
                negativeControl=True,
                replyOK=False,
                notice=210,
            ),
            "l-s-1-alcance-b": marked(
                "alcance",
                "l-s-1-alcance-b",
                dict(id="alcance", opened=True, read=True),
                otherRule=True,
            ),
            "l-p-1-recibo-b": marked(
                "recibo",
                "l-p-1-recibo-b",
                dict(id="recibo"),
                stamped=True,
                notices=[200, 300],
                retried=False,
            ),
            "l-p-1-job-ficha-a": marked(
                "processos",
                "l-p-1-job-ficha-a",
                dict(
                    id="test-familia",
                    opened=2,
                    pointed=1,
                    checks=dict(read=True, selo=False),
                    broken=False,
                    justified=True,
                ),
            ),
            "l-b-1-lme-02-cf": marked(
                "publico", "l-b-1-lme-02-cf", dict(id="q", recovered=[True], exposed=[False])
            ),
        }
        cases["l-b-1-lme-02-cf"]["search"].update(
            abstention=True, unknown=False, partialTotal=None, words=[3, None], second="invalid"
        )
        for name, score in cases.items():
            audit._score(name, score)
        for name in (
            "pre-private",
            "s-unknown",
            "s-s-l-b-1-quadros-b",
            "r2-pre-p",
            "r9-s-unknown",
            "r2-r2-l-b-1-quadros-b",
        ):
            with self.assertRaises(audit.Rejected):
                audit._group(name)

    def test_unknown_or_renamed_trace_fields_including_lists_and_aliases(self):
        for patch_row in (
            {"modelReply": "free text"},
            {"errors": [{"code": "free text"}]},
            {"exposed": [{"jobsListed": [1], "secret": True}]},
            {"memoryToolCalls": [dict(command="search", args=dict(query="private"))]},
            {"nativeThread": "unknown"},
            {"latencyMs": True},
        ):
            with self.subTest(field=next(iter(patch_row))):
                self.data["pre-l"] = sanitized(fixture(call(), end()))
                self.data["pre-l"][1].update(patch_row)
                self.rejected(audit.DATA)
        self.data["pre-l"] = sanitized(fixture(call(), end()))
        self.data["pre-l"][0]["fake"] = True
        self.rejected(audit.DATA)

    def test_no_echo_of_user_input_in_nested_fields_or_names(self):
        examples = (
            "fictional@example.invalid",
            "(11) 90000-0000",
            "/home/example",
            "D:\\path",
            "ghp_" + "x" * 33,
            "01234567-89ab-cdef-0123-456789abcdef",
            "sk-" + "a" * 40,
        )
        for value in examples:
            self.notes["pre-l"]["search"]["second"] = value
            err = self.rejected(audit.NOTES)
            self.assertNotIn(value, err)
            self.assertIn("identificador", err)
            self.notes["pre-l"] = sample()
            self.data["pre-l"][1]["usage"]["updates"][0][value] = False
            err = self.rejected(audit.DATA)
            self.assertNotIn(value, err)
            self.assertIn("identificador", err)
            del self.data["pre-l"][1]["usage"]["updates"][0][value]
        self.notes["pre-l"]["duplicate"]["actions"] = 11911112222
        self.assertIn("identificador", self.rejected(audit.NOTES))

    def test_notes_reject_wrong_type_unknown_names_and_extra_fields(self):
        for attr in (
            dict(words=["texto"]),
            dict(words=[True]),
            dict(second="texto"),
            dict(other=1),
            dict(firstWarned=None),
        ):
            self.notes["pre-l"] = sample()
            self.notes["pre-l"]["search"].update(attr)
            self.rejected(audit.NOTES)
        self.notes = {"pre-p": sample()}
        self.assertIn("divergentes", self.rejected(audit.NOTES))
        self.notes = {"pre-personal": sample()}
        self.assertNotIn("personal", self.rejected(audit.NOTES))

    def test_no_duplicate_json_or_gzip_metadata(self):
        self.assertIn("repetida", self.rejected(audit.NOTES, notes=b'{"test":"private","test":1}'))
        raw = json.dumps(self.data).encode()
        packed = gzip.compress(raw, mtime=0)
        self.rejected(audit.DATA, payload=packed + gzip.compress(b""))
        self.rejected(
            audit.DATA, payload=packed[:3] + b"\x08" + packed[4:10] + b"private\0" + packed[10:]
        )
        self.rejected(audit.DATA, payload=packed[:-2])
        self.rejected(audit.NOTES, notes=b'{"password":')

    def test_only_allowed_scenario_tools_and_safe_configuration(self):
        start = self.data["pre-l"][0]
        start["tools"] = ["Bash"]
        self.rejected(audit.DATA)
        start["tools"] = ["scenario.act"]
        start["codexSettings"]["features.apps"] = True
        self.rejected(audit.DATA)
        start["codexSettings"]["features.apps"] = False
        start["claudeSettings"]["connectors"] = "as the person has them"
        self.rejected(audit.DATA)


if __name__ == "__main__":
    unittest.main()
