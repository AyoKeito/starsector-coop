package coop.seed;

import coop.handshake.CoopChecksum;
import coop.net.CoopConnectionRole;
import coop.seed.CoopFingerprintDiff.Snapshot;
import coop.testing.LogCapture;
import coop.ui.CoopDesyncReason;
import coop.ui.CoopDoctorMarker;
import org.junit.jupiter.api.Test;

import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

class CoopFingerprintDiffTest {
    private static String rejection(Snapshot host, Snapshot guest) {
        return CoopSeedSync.fingerprintMismatch(CoopChecksum.sha256Text(host.canonical()),
                CoopChecksum.sha256Text(guest.canonical()));
    }

    @Test
    void duplicatesCancelOneForOneAndAdvisoryTagsMustCoverEveryUnmatchedSystem() {
        String row = "a||0||10|20";
        Snapshot host = new Snapshot(row + "\n" + row, "a");
        Snapshot guest = new Snapshot(row + "\nb||0||10|20\nc||0||40|50", "b\nc");
        String reason = rejection(host, guest);
        CoopFingerprintDiff diff = CoopFingerprintDiff.compare(host, guest, reason);
        assertEquals(List.of(row), diff.hostOnly());
        assertEquals(List.of("b||0||10|20", "c||0||40|50"), diff.guestOnly());
        assertTrue(diff.taggedSystemsOnly());
        assertFalse(CoopFingerprintDiff.compare(host, new Snapshot(guest.canonical(), "b"), reason)
                .taggedSystemsOnly());
        Snapshot market = new Snapshot("b|market|4|pirates|10|20", "b");
        assertFalse(CoopFingerprintDiff.compare(host, market, rejection(host, market)).taggedSystemsOnly());
    }

    @Test
    void absentInvalidOrStaleEvidenceCannotGenerateADiagnosis() {
        Snapshot host = new Snapshot("a||0||10|20", "");
        Snapshot guest = new Snapshot("b||0||10|20", "");
        String reason = rejection(host, guest);
        assertNull(CoopFingerprintDiff.compare(host, Snapshot.EMPTY, reason));
        assertNull(CoopFingerprintDiff.compare(guest, host, reason));
        assertNull(CoopFingerprintDiff.compare(host, host, ""));
        assertNull(CoopFingerprintDiff.compare(host, guest, "seedString: host=a guest=b"));
        for (String row : List.of("missing-columns", "a||0||x|2", "a||0||1|2\n")) {
            Snapshot malformed = new Snapshot(row, "");
            assertNull(CoopFingerprintDiff.compare(host, malformed, rejection(host, malformed)));
        }
        assertFalse(new Snapshot("a||0||1|2\rspoof", "").usable());
        assertFalse(new Snapshot("a||0||1|2\u2028spoof", "").usable());
        assertFalse(new Snapshot("a\n".repeat(4096), "").usable());
        assertFalse(new Snapshot("界".repeat(22000), "").usable());
        assertFalse(new Snapshot("a".repeat(65535), "ab").usable());
    }

    @Test
    void doctorKeepsOneLineCountsAndCapsExamplesForUnequalSectors() {
        Snapshot host = new Snapshot("a||0||1|2", "a");
        Snapshot guest = new Snapshot("b||0||1|2\n".repeat(11) + "b||0||1|2", "b");
        String reason = rejection(host, guest);
        LogCapture log = LogCapture.attach(CoopDoctorMarker.class);
        try {
            CoopDoctorMarker.log(CoopDesyncReason.classify(reason, CoopDesyncReason.Source.SEED_LOCK),
                    "session", CoopConnectionRole.GUEST, "guest", "host",
                    CoopFingerprintDiff.compare(host, guest, reason));
            String marker = log.matching("[COOP-DOCTOR]").get(0);
            assertTrue(marker.contains("hostEntries=1 guestEntries=12 hostOnly=1 guestOnly=12"), marker);
            assertFalse(marker.contains("mismatched="));
            assertFalse(marker.contains("\n"));
            assertTrue(marker.contains("unseeded randomness"));
            String rows = log.matching("Coop sector differences").get(0);
            assertEquals(8, rows.lines().filter(line -> line.startsWith("+ b")).count());
            assertTrue(rows.endsWith("+ ... 4 more"));
        } finally {
            log.detach();
        }
    }
}
