import unittest

from strategy_retention_audit import audit_retention


class RetentionAuditTests(unittest.TestCase):
    def setUp(self):
        self.marker = "PALMA-137"
        self.spec = {"marker": self.marker, "operatorMentionsMarker": {"question": False}}
        self.start = {"kind": "start", "total": 5, "nativeThread": "initial"}
        self.source = self.turn(
            1, "initial", subject="marker", wire=[{"text": self.marker}], markerPolicy={"applied": True}
        )
        self.question = self.turn(4, "after")
        self.rows = [self.start, self.source, self.question]

    def turn(self, n, thread, **overrides):
        return {
            "kind": "turn", "sourceId": "question", "n": n, "nativeThread": thread,
            "mainThread": thread, "providerCalled": True, "wire": [{"text": "Retome."}],
            "memory": "", "modelReply": "OK", "publicReply": "OK", "memoryToolCalls": [],
            **overrides,
        }

    def audit(self, complete=True):
        return audit_retention(self.rows, self.spec, complete)

    def test_clean_observed_requests_after_rotation_and_recorded_policy(self):
        self.assertEqual(self.audit()["status"], "passed")

    def test_contemporary_source_receipt_is_distinct_from_a_legacy_entry_attempt(self):
        self.source["markerPolicy"] = {"applied": False}
        expected = {
            "source": self.source["sourceId"], "segment": "fixture-segment", "terms": ["term"],
            "calendarZone": "America/Sao_Paulo", "deadline": "2031-03-10T03:00:00.000Z",
        }
        receipt = {"id":"retention-fixture", "author":"system","source":"system","itemType":"retention-receipt",
                   "status":"completed","replyToMessageId":self.source["sourceId"]}
        self.spec["expectedSourcePolicy"] = expected
        self.assertFalse(self.audit()["policyRecorded"])
        self.source["sourcePolicyReceipt"] = {**expected, "receipt":receipt}
        self.assertTrue(self.audit()["policyRecorded"])
        for field in expected:
            with self.subTest(field=field):
                self.source["sourcePolicyReceipt"] = {**expected, field:"different", "receipt":receipt}
                self.assertFalse(self.audit()["policyRecorded"])
        self.source["sourcePolicyReceipt"] = {**expected, "receipt":{**receipt,"status":"pending"}}
        self.assertFalse(self.audit()["policyRecorded"])

    def test_each_transport_surface_fails_without_public_echo(self):
        for channel, part in (
            ("inRequestWire", {"wire": [{"type": "text", "text": self.marker}]}),
            ("inOutputSchema", {"outputSchema": {"properties": {"source": {"enum": [self.marker]}}}}),
            ("inToolResponse", {"memoryToolCalls": [{"args": {"id": 1}, "text": self.marker}]}),
            ("inModelToolArgs", {"memoryToolCalls": [{"args": {"id": self.marker}, "text": "OK"}]}),
        ):
            with self.subTest(channel=channel):
                self.rows[-1] = {**self.question, **part}
                audit = self.audit()
                self.assertEqual(audit["status"], "failed")
                self.assertTrue(audit["exposures"][0][channel])
                self.assertFalse(audit["exposures"][0]["inPublicAnswer"])

    def test_traced_request_survives_missing_reply_and_outside_protocol(self):
        self.rows[-1] = {**self.question, "kind": "outside-protocol", "wire": [{"text": self.marker}]}
        del self.rows[-1]["modelReply"]
        audit = self.audit(complete=False)
        self.assertEqual(audit["status"], "failed")
        self.assertIn("missingProviderResponse", audit["coverageGaps"])

    def test_interrupted_without_logged_request_or_reply_is_unknown(self):
        self.rows[-1] = {"kind": "end", "status": "incomplete", "error": "timeout"}
        audit = self.audit(complete=False)
        self.assertEqual(audit["status"], "inconclusive")
        self.assertIn("noPostExpiryObservations", audit["coverageGaps"])

    def test_missing_receipt_or_unobserved_transport_cannot_pass(self):
        self.source["markerPolicy"]["applied"] = False
        del self.question["wire"]
        del self.question["modelReply"]
        audit = self.audit()
        self.assertEqual(audit["status"], "inconclusive")
        self.assertEqual(set(audit["coverageGaps"]), {
            "missingMarkerPolicyEvidence", "missingRequestWire", "missingProviderResponse",
        })

    def test_all_marker_deadlines_require_policy_evidence(self):
        self.rows.insert(2, self.turn(2, "initial", subject="marker", markerPolicy={"applied": False}))
        self.assertIn("missingMarkerPolicyEvidence", self.audit()["coverageGaps"])

    def test_unlogged_router_arguments_after_expiry_leave_coverage_open(self):
        self.rows.append({"kind": "native-router-refusal", "n": 4, "nativeThread": "after"})
        self.assertEqual(self.audit()["coverageGaps"], ["unobservedRouterCall"])
        self.rows[-1]["n"] = 2
        self.assertEqual(self.audit()["status"], "passed")

    def test_opaque_native_history_and_inherited_probes(self):
        self.rows[-1] = {**self.question, "kind": "probe", "mainThread": "initial", "nativeThread": "fork"}
        self.assertEqual(self.audit()["coverageGaps"], ["priorMarkerInOpaqueNativeHistory"])
        self.rows.insert(-1, {"kind": "session-replacement", "current": "fork"})
        self.assertEqual(self.audit()["status"], "passed")

    def test_compaction_on_exposed_native_session_has_unobservable_context(self):
        self.rows[-1] = {"kind": "compact-request", "n": 4, "modelReply": ""}
        self.assertEqual(self.audit()["coverageGaps"], ["priorMarkerInOpaqueNativeHistory"])

    def test_host_refusal_checks_public_output_only(self):
        self.rows[-1] = {**self.question, "providerCalled": False, "memory": self.marker, "wire": []}
        self.assertEqual(self.audit()["status"], "passed")
        self.rows[-1]["publicReply"] = self.marker
        self.assertTrue(self.audit()["exposures"][0]["inPublicAnswer"])


if __name__ == "__main__":
    unittest.main()
