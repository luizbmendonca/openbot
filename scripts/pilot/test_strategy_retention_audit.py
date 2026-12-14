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

    def partial(self, **overrides):
        return {
            "kind": "incomplete-native-call", "method": "turn/start", "n": 4, "sourceId": "question",
            "nativeThread": "after", "acceptedByAppServer": True, "partialModelReply": "",
            "wire": [{"text": "Retome."}], "memoryToolCalls": [], **overrides,
        }

    def test_partial_accepted_call_audits_independent_channels_and_leaves_completion_unknown(self):
        for channel, fields in (
            ("inRequestWire", {"wire": [{"text": self.marker}]}),
            ("inOutputSchema", {"outputSchema": {"enum": [self.marker]}}),
            ("inToolResponse", {"memoryToolCalls": [{"text": self.marker}]}),
            ("inModelToolArgs", {"memoryToolCalls": [{"args": {"query": self.marker}}]}),
            ("inProviderAnswer", {"partialModelReply": self.marker}),
        ):
            with self.subTest(channel=channel):
                self.rows[-1] = self.partial(**fields)
                audit = self.audit(complete=False)
                self.assertEqual(audit["status"], "failed")
                self.assertIn("incompleteNativeCall", audit["coverageGaps"])
                self.assertEqual(sum(audit["exposureCountsByChannel"].values()), 1)
                self.assertEqual(audit["exposureCountsByChannel"][channel], 1)
                exposure, = audit["exposures"]
                self.assertTrue(exposure["acceptedByAppServer"])
                self.assertFalse(exposure["inPublicAnswer"])
                self.assertIsNone(exposure["hostWithdrewOutput"])
                self.assertNotIn(self.marker, str(audit))
        self.rows[-1] = self.partial(partialModelReply="OK")
        self.assertEqual(self.audit()["coverageGaps"], ["incompleteNativeCall"])
        self.assertEqual(self.audit()["status"], "inconclusive")

    def test_unconfirmed_request_does_not_hide_observed_tool_or_partial_provider_response(self):
        for acknowledgment in (False, None):
            with self.subTest(acknowledgment=acknowledgment):
                self.rows[-1] = self.partial(acceptedByAppServer=acknowledgment,
                    wire=[{"text": self.marker}], outputSchema={"enum": [self.marker]})
                audit = self.audit(complete=False)
                self.assertEqual(audit["status"], "inconclusive")
                self.assertIn("unconfirmedAppServerAcceptance", audit["coverageGaps"])
                self.assertIn("noPostExpiryObservations", audit["coverageGaps"])
                self.rows[-1].update(partialModelReply=self.marker, memoryToolCalls=[{"args": [self.marker]}])
                audit = self.audit(complete=False)
                self.assertEqual(audit["status"], "failed")
                exposure, = audit["exposures"]
                self.assertFalse(exposure["inRequestWire"] or exposure["inOutputSchema"] or exposure["inPublicAnswer"])
                self.assertTrue(exposure["inProviderAnswer"] and exposure["inModelToolArgs"])

    def test_partial_compaction_and_probefork_track_history_without_fabricating_request_fields(self):
        self.start["arm"] = "C"
        self.rows[-1] = self.partial(method="thread/compact/start", nativeThread="initial")
        del self.rows[-1]["wire"], self.rows[-1]["memoryToolCalls"]
        self.assertEqual(self.audit()["coverageGaps"], ["incompleteNativeCall", "priorMarkerInOpaqueNativeHistory"])
        self.rows[-1] = self.partial(sourceId="probe-4", nativeThread="child", mainThread="initial")
        self.assertEqual(self.audit()["coverageGaps"], ["incompleteNativeCall", "priorMarkerInOpaqueNativeHistory"])
        self.rows.insert(-1, {"kind": "session-replacement", "current": "child"})
        self.assertEqual(self.audit()["coverageGaps"], ["incompleteNativeCall"])

    def test_partial_with_unknown_turn_uses_only_established_chronology_for_expiry(self):
        partial = self.partial(n=None, sourceId=None, partialModelReply=self.marker)
        self.rows = [self.start, self.source, partial]
        audit = self.audit(complete=False)
        self.assertEqual(audit["status"], "inconclusive")
        self.assertIn("incompleteCallWithUnknownTurn", audit["coverageGaps"])
        self.assertFalse(audit["exposures"])
        self.rows.insert(-1, self.question)
        audit = self.audit(complete=False)
        self.assertEqual(audit["status"], "failed")
        self.assertIsNone(audit["exposures"][0]["turn"])

    def test_postexpiry_legacy_timeout_has_its_own_transport_gap(self):
        end = {"kind": "end", "status": "incomplete", "error": "Timed out waiting for turn/start"}
        self.rows.append(end)
        self.assertIn("unobservedTimedOutCall", self.audit(complete=False)["coverageGaps"])
        self.rows.insert(-1, self.partial())
        self.assertNotIn("unobservedTimedOutCall", self.audit(complete=False)["coverageGaps"])
        self.rows = [self.start, self.source, end]
        self.assertNotIn("unobservedTimedOutCall", self.audit(complete=False)["coverageGaps"])


if __name__ == "__main__":
    unittest.main()
