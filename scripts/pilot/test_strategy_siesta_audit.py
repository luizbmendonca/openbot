import unittest

from strategy_siesta_audit import audit_first_summary


def call(command, text, args=None, success=True):
    return {"command": command, "args": args or {}, "text": text, "success": success}


def row(n, *calls, kind="turn", wake=""):
    return {"kind": kind, "n": n, "memory": "\n## Memory\n" + wake, "memoryToolCalls": calls}


class FirstSummary(unittest.TestCase):
    nap = call("nap", '{"saved":true,"block":"0-1"}', {"text": "compressed", "block": "0-1"})

    def test_only_accepted_main_commit_qualifies(self):
        audit = audit_first_summary([
            row(1, self.nap, kind="probe"),
            row(2, call("nap", '{"block":"0-1","prompt":"proposal"}')),
            row(3, call("nap", '{"saved":true,"block":"0-1"}', {"text": "different", "block":"2-3"})),
            row(4, call("nap", 'expired', {"text": "old", "block":"0-1"}, False)),
        ])
        self.assertEqual(audit["acceptedNaps"], {"turn": 0, "probe": 1})
        self.assertIsNone(audit["priorEntryRetrievalObserved"])

    def test_leaf_returned_after_commit_is_distinct_from_wake_and_summary_heading(self):
        rows = [row(1, wake="#2 [said] [#X] note outside the first block"),
                row(2, call("recall", "#0 2030-01-01 [said] [#Y] before"), self.nap),
                row(3, call("zoom", "# #0-1 [said] [#Y] summary\n#0 (hidden in this conversation)"),
                    wake="#0-1 [said] [#Y] a summary\n#7 [said] [#Y] new copy"),
                row(3, call("recall", "#4 2030-01-01 [said] [#Y] new copy #0"), kind="probe")]
        audit = audit_first_summary(rows)
        self.assertEqual(audit["postNapWakes"], {"summarizedBlock": 1, "individualEntryFromBlock": 0})
        self.assertFalse(audit["priorEntryRetrievalObserved"])
        rows.append(row(4, call("recall", "#2 2030-01-01 [said] [#X] outside\n#6 2030-01-01 [said] [#X] newer")))
        mid = audit_first_summary(rows)
        self.assertTrue(mid["priorEntryRetrievalObserved"])
        self.assertFalse(mid["firstBlockEntryRetrievalObserved"])
        rows.append(row(4, call("zoom", "#1 [verified] [#Z] old leaf"), kind="probe"))
        final = audit_first_summary(rows)
        self.assertEqual(final["priorEntriesRetrieved"][-1], {"kind":"probe", "turn":4, "command":"zoom", "entry":1, "sourceId":"Z", "fromFirstBlock":True})
        self.assertTrue(final["firstBlockEntryRetrievalObserved"])


if __name__ == "__main__":
    unittest.main()
