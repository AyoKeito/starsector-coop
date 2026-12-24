package coop.seed;

import coop.handshake.CoopChecksum;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** Diagnostic evidence only. The seed lock always compares its own live fingerprint. */
public record CoopFingerprintDiff(int hostEntries, int guestEntries, List<String> hostOnly,
                                  List<String> guestOnly, boolean taggedSystemsOnly) {
    private static final int MAX_BYTES = 64 * 1024;
    private static final int MAX_ROWS = 4096;

    /** Tags are advisory and deliberately separate from the exact fingerprint input. */
    public record Snapshot(String canonical, String taggedSystemIds) {
        public static final Snapshot EMPTY = new Snapshot("", "");

        public boolean usable() {
            if (canonical.isEmpty() || canonical.length() > MAX_BYTES || taggedSystemIds.length() > MAX_BYTES
                    || canonical.getBytes(StandardCharsets.UTF_8).length
                    + taggedSystemIds.getBytes(StandardCharsets.UTF_8).length > MAX_BYTES) {
                return false;
            }
            return safeLines(canonical) && safeLines(taggedSystemIds);
        }

        private static boolean safeLines(String text) {
            int rows = 1;
            for (int i = 0; i < text.length(); i++) {
                char c = text.charAt(i);
                if (c == '\n') {
                    if (++rows > MAX_ROWS) {
                        return false;
                    }
                } else if (Character.isISOControl(c) || c == '\u2028' || c == '\u2029') {
                    return false;
                }
            }
            return true;
        }
    }

    /** Stale, missing, oversized or unrelated snapshots fall back to the local canonical dump. */
    public static CoopFingerprintDiff compare(Snapshot host, Snapshot guest, String rejection) {
        if (!host.usable() || !guest.usable()) {
            return null;
        }
        String expected = CoopSeedSync.fingerprintMismatch(CoopChecksum.sha256Text(host.canonical()),
                CoopChecksum.sha256Text(guest.canonical()));
        if (expected.isEmpty() || !expected.equals(rejection)) {
            return null;
        }
        String[] hostRows = host.canonical().split("\n", -1);
        String[] guestRows = guest.canonical().split("\n", -1);
        if (!validRows(hostRows) || !validRows(guestRows)) {
            return null;
        }
        List<String> hostOnly = subtract(hostRows, guestRows);
        List<String> guestOnly = subtract(guestRows, hostRows);
        if (hostOnly.isEmpty() && guestOnly.isEmpty()) {
            return null;
        }
        return new CoopFingerprintDiff(hostRows.length, guestRows.length, hostOnly, guestOnly,
                taggedSystems(hostOnly, host.taggedSystemIds()) && taggedSystems(guestOnly, guest.taggedSystemIds()));
    }

    private static boolean validRows(String[] rows) {
        for (String row : rows) {
            String[] fields = row.split("\\|", -1);
            if (fields.length != 6) {
                return false;
            }
            try {
                Integer.parseInt(fields[2]);
                Integer.parseInt(fields[4]);
                Integer.parseInt(fields[5]);
            } catch (NumberFormatException invalid) {
                return false;
            }
        }
        return true;
    }

    // Cancel matching occurrences, preserving duplicate rows and each sector's canonical order.
    private static List<String> subtract(String[] rows, String[] other) {
        Map<String, Integer> remaining = new HashMap<>();
        for (String row : other) {
            remaining.merge(row, 1, Integer::sum);
        }
        List<String> result = new ArrayList<>();
        for (String row : rows) {
            int count = remaining.getOrDefault(row, 0);
            if (count == 0) {
                result.add(row);
            } else {
                remaining.put(row, count - 1);
            }
        }
        return List.copyOf(result);
    }

    private static boolean taggedSystems(List<String> rows, String ids) {
        Set<String> tagged = new HashSet<>(List.of(ids.split("\n")));
        for (String row : rows) {
            int end = row.indexOf('|');
            if (end <= 0 || !row.startsWith("||0||", end) || !tagged.contains(row.substring(0, end))) {
                return false;
            }
        }
        return true;
    }
}
