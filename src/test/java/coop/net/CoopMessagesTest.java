package coop.net;

import coop.session.CoopPlayerInfo;
import coop.handshake.CoopHandshakeManifest;
import coop.seed.CoopFingerprintDiff;
import coop.stats.CoopSessionStats;
import coop.stats.CoopSessionStatsCodec;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

class CoopMessagesTest {
    @Test
    void lightFactoriesPreserveNestedEscapingAndPayloadNames() {
        String encoded = "LIGHT:line\n\"quoted\"\\slash\t界";
        List<CoopMessages.Message> messages = List.of(
                CoopMessages.lightSet("session-a", 1, 12, encoded),
                CoopMessages.lightRequest("session-a", 2, 12, encoded),
                CoopMessages.lightResult("session-a", 3, 12, encoded));
        List<String> fields = List.of("lights", "request", "result");
        List<CoopMessages.Type> types = List.of(CoopMessages.Type.LIGHT_SET,
                CoopMessages.Type.LIGHT_REQUEST, CoopMessages.Type.LIGHT_RESULT);
        for (int i = 0; i < messages.size(); i++) {
            CoopMessages.Message original = messages.get(i).withSenderId("host-player");
            CoopMessages.Message decoded = CoopMessages.decode(CoopMessages.encode(original));
            assertEquals(original, decoded);
            assertEquals(types.get(i), decoded.type());
            assertEquals(Map.of(fields.get(i), encoded), CoopMessages.decodePayload(decoded));
            assertEquals("host-player", decoded.senderId());
        }
    }

    @Test
    void lightFactoriesRequireSessionAndNonemptyPayload() {
        assertThrows(NullPointerException.class, () -> CoopMessages.lightSet(null, 1, 2, "recipe"));
        assertThrows(IllegalArgumentException.class, () -> CoopMessages.lightRequest("", 1, 2, "request"));
        assertThrows(IllegalArgumentException.class, () -> CoopMessages.lightResult("s", 1, 2, " "));
        assertThrows(IllegalArgumentException.class, () -> CoopMessages.lightSet("s", 1, 2, ""));
    }

    @Test
    void dwellerClaimTokenRoundTripsWithoutChangingOrdinaryInteractionPayloads() {
        String token = "10000000-0000-0000-0000-000000000001";
        List<CoopMessages.Message> correlated = List.of(
                CoopMessages.interactionClaim("s", 1, 2, "light:1", "Abyssal Light", "guest", token),
                CoopMessages.interactionAccept("s", 2, 2, "light:1", "guest", "Abyssal Light", 3, token),
                CoopMessages.interactionReject("s", 3, 2, "light:1", "busy", token));
        for (CoopMessages.Message message : correlated) {
            CoopMessages.Message decoded = CoopMessages.decode(CoopMessages.encode(message));
            assertEquals(message, decoded); assertEquals(token, CoopMessages.interactionLightClaimToken(decoded));
        }
        List<CoopMessages.Message> ordinary = List.of(
                CoopMessages.interactionClaim("s", 1, 2, "planet", "Planet", "guest"),
                CoopMessages.interactionAccept("s", 2, 2, "planet", "guest", "Planet", 3),
                CoopMessages.interactionReject("s", 3, 2, "planet", "busy"));
        for (CoopMessages.Message message : ordinary) {
            assertFalse(CoopMessages.decodePayload(message).containsKey("lightClaimToken"));
            assertNull(CoopMessages.interactionLightClaimToken(message));
        }
        assertThrows(IllegalArgumentException.class, () -> CoopMessages.interactionClaim("s", 1, 2, "light:1", "Light", "guest", " "));
        assertThrows(IllegalArgumentException.class, () -> CoopMessages.interactionAccept("s", 1, 2, "light:1", "guest", "Light", 3, "x".repeat(129)));
        assertThrows(IllegalArgumentException.class, () -> CoopMessages.interactionLightClaimToken(
                new CoopMessages.Message(CoopMessages.Type.INTERACTION_ACCEPT, "s", 1, 2, "{\"lightClaimToken\":123}")));
    }

    @Test
    void wreckFactoriesRoundTripTheCompleteRecipeAndCanonicalIds() {
        String ids = coop.campaign.CoopWreckRecord.encodeIds(List.of("wreck:a", "wreck:b"));
        String recipe = coop.campaign.CoopWreckFixtures.sample("wreck:a").encode();
        List<CoopMessages.Message> messages = List.of(
                CoopMessages.wreckSet("session-a", 7, 123, ids),
                CoopMessages.wreckAdd("session-a", 8, 123, recipe),
                CoopMessages.wreckRemove("session-a", 9, 123, "wreck:a"),
                CoopMessages.wreckConsume("session-a", 10, 123, ids),
                CoopMessages.wreckAdd("session-a", 11, 123, recipe, 42),
                CoopMessages.wreckMutation("session-a", 12, 123, "opaque-mut:line\n\"quoted\""),
                CoopMessages.wreckMutationAck("session-a", 13, 123, "opaque-ack:line\n\"quoted\""));
        for (CoopMessages.Message original : messages) {
            CoopMessages.Message decoded = CoopMessages.decode(CoopMessages.encode(original));
            assertEquals(original, decoded);
        }
        assertEquals(ids, CoopMessages.requiredPayloadString(messages.get(0), "wrecks"));
        assertEquals(coop.campaign.CoopWreckFixtures.sample("wreck:a"), coop.campaign.CoopWreckRecord.decode(
                CoopMessages.requiredPayloadString(messages.get(1), "wreck")));
        assertEquals("wreck:a", CoopMessages.requiredPayloadString(messages.get(2), "wreckId"));
        assertEquals(ids, CoopMessages.requiredPayloadString(messages.get(3), "wrecks"));
        assertEquals(42L, CoopMessages.requiredPayloadLong(messages.get(4), "revision"));
        assertEquals("opaque-mut:line\n\"quoted\"", CoopMessages.requiredPayloadString(messages.get(5), "mutation"));
        assertEquals("opaque-ack:line\n\"quoted\"", CoopMessages.requiredPayloadString(messages.get(6), "ack"));
        assertThrows(IllegalArgumentException.class, () -> CoopMessages.wreckAdd("session-a", 14, 123, recipe, -1));
    }

    @Test
    void pingMessageEncodesDeterministicEnvelopeJson() {
        CoopMessages.Message ping = CoopMessages.ping("session-a", 7L, 123456789L);

        assertEquals(
                "{\"type\":\"PING\",\"sessionId\":\"session-a\",\"seq\":7,\"sentAtMillis\":123456789,\"payloadJson\":\"{}\",\"senderId\":null}",
                CoopMessages.encode(ping));
    }

    @Test
    void pongMessageRoundTripsPayloadJson() {
        CoopMessages.Message pong = CoopMessages.pong("session-a", 8L, 123456799L, 7L);
        String json = CoopMessages.encode(pong);

        CoopMessages.Message decoded = CoopMessages.decode(json);

        assertEquals(CoopMessages.Type.PONG, decoded.type());
        assertEquals("session-a", decoded.sessionId());
        assertEquals(8L, decoded.seq());
        assertEquals(123456799L, decoded.sentAtMillis());
        assertEquals("{\"pingSeq\":7}", decoded.payloadJson());
    }

    @Test
    void nullableSessionIdRoundTripsForLobbyHello() {
        CoopMessages.Message hello = CoopMessages.lobbyHello(1L, 2000L,
                new CoopPlayerInfo("guest-player", "Guest"));

        CoopMessages.Message decoded = CoopMessages.decode(CoopMessages.encode(hello));

        assertEquals(CoopMessages.Type.LOBBY_HELLO, decoded.type());
        assertNull(decoded.sessionId());
        assertEquals("{\"playerId\":\"guest-player\",\"playerName\":\"Guest\"}", decoded.payloadJson());
    }

    @Test
    void lobbyHelloEncodesDeterministicPlayerPayload() {
        CoopMessages.Message hello = CoopMessages.lobbyHello(3L, 4000L,
                new CoopPlayerInfo("guest-player", "Guest"));

        assertEquals(
                "{\"type\":\"LOBBY_HELLO\",\"sessionId\":null,\"seq\":3,\"sentAtMillis\":4000,"
                        + "\"payloadJson\":\"{\\\"playerId\\\":\\\"guest-player\\\",\\\"playerName\\\":\\\"Guest\\\"}\",\"senderId\":null}",
                CoopMessages.encode(hello));

        Map<String, Object> payload = CoopMessages.decodePayload(hello);
        assertEquals("guest-player", payload.get("playerId"));
        assertEquals("Guest", payload.get("playerName"));
    }

    @Test
    void lobbyAcceptRoundTripsProvisionalLobbyAndHostPlayerInfo() {
        CoopMessages.Message accept = CoopMessages.lobbyAccept(4L, 5000L, "lobby-a",
                new CoopPlayerInfo("host-player", "Host"));

        CoopMessages.Message decoded = CoopMessages.decode(CoopMessages.encode(accept));
        Map<String, Object> payload = CoopMessages.decodePayload(decoded);

        assertEquals(CoopMessages.Type.LOBBY_ACCEPT, decoded.type());
        assertNull(decoded.sessionId());
        assertEquals("lobby-a", payload.get("provisionalLobbyId"));
        assertEquals("host-player", payload.get("hostPlayerId"));
        assertEquals("Host", payload.get("hostName"));
    }

    @Test
    void lobbyRejectRoundTripsReason() {
        CoopMessages.Message reject = CoopMessages.lobbyReject(5L, 6000L, "Lobby already has a guest");

        CoopMessages.Message decoded = CoopMessages.decode(CoopMessages.encode(reject));
        Map<String, Object> payload = CoopMessages.decodePayload(decoded);

        assertEquals(CoopMessages.Type.LOBBY_REJECT, decoded.type());
        assertNull(decoded.sessionId());
        assertEquals("Lobby already has a guest", payload.get("reason"));
    }

    @Test
    void handshakeManifestRoundTripsManifestAndIronMode() {
        CoopHandshakeManifest manifest = new CoopHandshakeManifest("0.98a-RC8", "0.1.0", "commit-a", List.of());

        CoopMessages.Message message = CoopMessages.handshakeManifest(6L, 7000L, manifest, false);
        CoopMessages.Message decoded = CoopMessages.decode(CoopMessages.encode(message));
        Map<String, Object> payload = CoopMessages.decodePayload(decoded);

        assertEquals(CoopMessages.Type.HANDSHAKE_MANIFEST, decoded.type());
        assertNull(decoded.sessionId());
        assertEquals(manifest, CoopHandshakeManifest.fromJson((String) payload.get("manifestJson")));
        assertEquals("false", payload.get("ironMode"));
    }

    @Test
    void handshakeAcceptResultCarriesCanonicalSessionId() {
        CoopMessages.Message result = CoopMessages.handshakeResultAccept(7L, 8000L, "session-a");

        CoopMessages.Message decoded = CoopMessages.decode(CoopMessages.encode(result));
        Map<String, Object> payload = CoopMessages.decodePayload(decoded);

        assertEquals(CoopMessages.Type.HANDSHAKE_RESULT, decoded.type());
        assertEquals("session-a", decoded.sessionId());
        assertEquals("true", payload.get("accepted"));
        assertEquals("session-a", payload.get("sessionId"));
        assertEquals("", payload.get("diff"));
    }

    @Test
    void handshakeRejectResultCarriesReadableDiffWithoutCanonicalSessionId() {
        CoopMessages.Message result = CoopMessages.handshakeResultReject(8L, 9000L,
                "mod utility.version: host=1.0.0 guest=1.1.0");

        CoopMessages.Message decoded = CoopMessages.decode(CoopMessages.encode(result));
        Map<String, Object> payload = CoopMessages.decodePayload(decoded);

        assertEquals(CoopMessages.Type.HANDSHAKE_RESULT, decoded.type());
        assertNull(decoded.sessionId());
        assertEquals("false", payload.get("accepted"));
        assertEquals("", payload.get("sessionId"));
        assertEquals("mod utility.version: host=1.0.0 guest=1.1.0", payload.get("diff"));
    }

    @Test
    void seedDiagnosticsAreOptionalBoundedAndRoundTripWithoutChangingTheRejectReason() {
        var snapshot = new CoopFingerprintDiff.Snapshot("a\"\\界||0||1|2\nb||0||3|4", "a\"\\界\nb");
        for (CoopMessages.Message message : List.of(
                CoopMessages.seedLockRequest("s", 1, 2, 3, "seed", "hash", "id", true, snapshot),
                CoopMessages.seedLockReject("s", 1, 2, "reason", snapshot))) {
            var decoded = CoopMessages.decode(CoopMessages.encode(message));
            assertEquals(snapshot, CoopMessages.fingerprintEvidence(CoopMessages.payload(decoded)));
        }
        var tooLarge = new CoopFingerprintDiff.Snapshot("界".repeat(23000), "");
        assertEquals(CoopMessages.seedLockReject("s", 1, 2, "reason"),
                CoopMessages.seedLockReject("s", 1, 2, "reason", tooLarge));
        assertEquals(CoopMessages.seedLockRequest("s", 1, 2, 3, "seed", "hash", "id", true),
                CoopMessages.seedLockRequest("s", 1, 2, 3, "seed", "hash", "id", true, tooLarge));
    }

    @Test
    void seedLockRequestCarriesSeedHostFingerprintAndCampaignId() {
        CoopMessages.Message request = CoopMessages.seedLockRequest(
                "session-a", 9L, 10000L, 123456789L, "coop-00000000075bcd15", "fingerprint-host",
                "campaign-uuid-1", true);

        CoopMessages.Message decoded = CoopMessages.decode(CoopMessages.encode(request));
        Map<String, Object> payload = CoopMessages.decodePayload(decoded);

        assertEquals(CoopMessages.Type.SEED_LOCK_REQUEST, decoded.type());
        assertEquals("session-a", decoded.sessionId());
        assertEquals(123456789L, payload.get("seedLong"));
        assertEquals("coop-00000000075bcd15", payload.get("seedString"));
        assertEquals("fingerprint-host", payload.get("sectorFingerprint"));
        assertEquals("campaign-uuid-1", payload.get("campaignId"));
        assertEquals("campaign-uuid-1", CoopMessages.requiredPayloadString(decoded, "campaignId"));
        assertEquals("true", CoopMessages.requiredPayloadString(decoded, "campaignIdMinted"));
        assertEquals(123456789L, CoopMessages.requiredPayloadLong(decoded, "seedLong"));
    }

    @Test
    void seedLockAckCarriesGuestFingerprint() {
        CoopMessages.Message ack = CoopMessages.seedLockAck("session-a", 10L, 11000L, "fingerprint-guest");

        CoopMessages.Message decoded = CoopMessages.decode(CoopMessages.encode(ack));
        Map<String, Object> payload = CoopMessages.decodePayload(decoded);

        assertEquals(CoopMessages.Type.SEED_LOCK_ACK, decoded.type());
        assertEquals("session-a", decoded.sessionId());
        assertEquals("fingerprint-guest", payload.get("sectorFingerprint"));
    }

    @Test
    void seedLockRejectCarriesReadableReason() {
        CoopMessages.Message reject = CoopMessages.seedLockReject(
                "session-a", 11L, 12000L, "sectorFingerprint: host=a guest=b");

        CoopMessages.Message decoded = CoopMessages.decode(CoopMessages.encode(reject));
        Map<String, Object> payload = CoopMessages.decodePayload(decoded);

        assertEquals(CoopMessages.Type.SEED_LOCK_REJECT, decoded.type());
        assertEquals("session-a", decoded.sessionId());
        assertEquals("sectorFingerprint: host=a guest=b", payload.get("reason"));
    }

    @Test
    void datagramEnvelopeRoundTripsHighFrequencyPayload() {
        String body = "player-a|Guest|corvus\nmember-1|wolf|wolf_Assault";
        String encoded = CoopMessages.datagram(
                "0123456789abcdef", "fedcba9876543210", CoopMessages.Type.FLEET_SNAPSHOT, 7L, 12345L, body);

        CoopMessages.Datagram decoded = CoopMessages.parseDatagram(encoded);

        assertEquals("0123456789abcdef", decoded.token());
        assertEquals("fedcba9876543210", decoded.senderId());
        assertEquals(CoopMessages.Type.FLEET_SNAPSHOT, decoded.type());
        assertEquals(1, decoded.sections().size());
        assertEquals(7L, decoded.sections().get(0).epoch());
        assertEquals(12345L, decoded.sections().get(0).sentGameTimeMillis());
        assertEquals(0, decoded.sections().get(0).chunk());
        assertEquals(body, decoded.sections().get(0).body());
    }

    @Test
    void datagramEnvelopeRoundTripsAnExplicitChunkIndex() {
        String encoded = CoopMessages.datagram("token", "sender",
                CoopMessages.Type.NPC_FLEET_MOTION, 9L, 900L, 3, "slice");

        CoopMessages.Datagram decoded = CoopMessages.parseDatagram(encoded);

        assertEquals(3, decoded.sections().get(0).chunk());
        assertEquals("slice", decoded.sections().get(0).body());
    }

    @Test
    void datagramEnvelopeRoundTripsRedundantSectionsOldestFirst() {
        // Bodies deliberately exercise the characters the section split must not trip on: the batch
        // codecs use newlines and pipes internally, never the envelope's unit separator.
        String older = "3\nfleet-a|corvus|1.0|2.0|0.5|0.5";
        String newer = "3\nfleet-a|corvus|1.5|2.5|0.5|0.5";
        String encoded = CoopMessages.datagram("token", "sender", CoopMessages.Type.NPC_FLEET_MOTION,
                java.util.List.of(new CoopMessages.DatagramSection(4L, 400L, older),
                        new CoopMessages.DatagramSection(5L, 500L, newer)));

        CoopMessages.Datagram decoded = CoopMessages.parseDatagram(encoded);

        assertEquals(2, decoded.sections().size());
        assertEquals(4L, decoded.sections().get(0).epoch());
        assertEquals(older, decoded.sections().get(0).body());
        assertEquals(5L, decoded.sections().get(1).epoch());
        assertEquals(500L, decoded.sections().get(1).sentGameTimeMillis());
        assertEquals(newer, decoded.sections().get(1).body());
    }

    @Test
    void malformedDatagramEnvelopeIsRejected() {
        assertThrows(IllegalArgumentException.class,
                () -> CoopMessages.parseDatagram("token|FLEET_SNAPSHOT|payload"));
        // A stamp that is not a number is malformed, not a zero.
        String badStamp = CoopMessages.datagram(
                        "token", "sender", CoopMessages.Type.FLEET_SNAPSHOT, 10L, 0L, "body")
                .replace("10", "x0");
        assertThrows(IllegalArgumentException.class, () -> CoopMessages.parseDatagram(badStamp));
    }

    @Test
    void datagramSectionWithANonIntegerChunkIsMalformed() {
        String encoded = CoopMessages.datagram("token", "sender",
                CoopMessages.Type.FLEET_SNAPSHOT, 1L, 2L, 7, "body");

        assertThrows(IllegalArgumentException.class,
                () -> CoopMessages.parseDatagram(encoded.replace("\u001f7\u001f", "\u001fx\u001f")));
    }

    // ---- Phase 20.1 header-only parse -----------------------------------------------------------

    @Test
    void datagramHeaderParseReadsThePrefixWithoutTheSections() {
        String encoded = CoopMessages.datagram("0123456789abcdef", "fedcba9876543210",
                CoopMessages.Type.NPC_FLEET_MOTION, 4L, 400L, "a-body-the-header-parse-never-touches");

        CoopMessages.DatagramHeader header = CoopMessages.parseDatagramHeader(encoded);

        assertEquals("0123456789abcdef", header.token());
        assertEquals("fedcba9876543210", header.senderId());
        assertEquals(CoopMessages.Type.NPC_FLEET_MOTION, header.type());
    }

    /**
     * The transport runs this on every inbound packet including hostile ones, so it must have exactly
     * one failure mode: {@link IllegalArgumentException}, never a runtime surprise the receive loop
     * does not catch.
     */
    @Test
    void datagramHeaderParseRejectsEveryMalformedShapeWithIllegalArgument() {
        assertThrows(IllegalArgumentException.class, () -> CoopMessages.parseDatagramHeader(null));
        assertThrows(IllegalArgumentException.class, () -> CoopMessages.parseDatagramHeader(""));
        assertThrows(IllegalArgumentException.class, () -> CoopMessages.parseDatagramHeader("token"));
        assertThrows(IllegalArgumentException.class,
                () -> CoopMessages.parseDatagramHeader("token\u001fsender"));
        // Header with no section at all is not something this transport emits.
        assertThrows(IllegalArgumentException.class,
                () -> CoopMessages.parseDatagramHeader("token\u001fsender\u001fPING"));
        assertThrows(IllegalArgumentException.class,
                () -> CoopMessages.parseDatagramHeader("token\u001fsender\u001fNOT_A_TYPE\u001f1\u001f2\u001f0\u001fbody"));
    }

    // ---- red-team A5/C2: bounded stamps, and the chunk in the header -----------------------------

    @Test
    void a5_aDatagramWithAnOutOfRangeChunkIsRejectedAtParse() {
        String encoded = CoopMessages.datagram("token", "sender",
                CoopMessages.Type.FLEET_SNAPSHOT, 1L, 2L, 7, "body");

        // The chunk index keys receiver-side per-chunk state; an unbounded index is an unbounded map.
        assertThrows(IllegalArgumentException.class, () -> CoopMessages.parseDatagram(
                encoded.replace("\u001f7\u001f", "\u001f-1\u001f")));
        assertThrows(IllegalArgumentException.class, () -> CoopMessages.parseDatagram(
                encoded.replace("\u001f7\u001f", "\u001f" + CoopMessages.MAX_DATAGRAM_CHUNKS + "\u001f")));
        assertThrows(IllegalArgumentException.class, () -> CoopMessages.parseDatagram(
                encoded.replace("\u001f7\u001f", "\u001f2000000000\u001f")));

        // The last legal index still parses, so the bound is a bound and not an off-by-one.
        assertEquals(CoopMessages.MAX_DATAGRAM_CHUNKS - 1, CoopMessages.parseDatagram(
                        encoded.replace("\u001f7\u001f",
                                "\u001f" + (CoopMessages.MAX_DATAGRAM_CHUNKS - 1) + "\u001f"))
                .sections().get(0).chunk());
    }

    @Test
    void a5_aDatagramWithMoreSectionsThanTheCapIsRejectedAtParse() {
        List<CoopMessages.DatagramSection> tooMany = new ArrayList<>();
        for (int i = 0; i <= CoopMessages.MAX_DATAGRAM_SECTIONS; i++) {
            tooMany.add(new CoopMessages.DatagramSection(i + 1, i * 10L, 0, "body-" + i));
        }
        String encoded = CoopMessages.datagram("token", "sender",
                CoopMessages.Type.NPC_FLEET_MOTION, tooMany);

        assertThrows(IllegalArgumentException.class, () -> CoopMessages.parseDatagram(encoded));

        // Redundancy composes two; the cap is only ever reached by a sender that chose to.
        assertEquals(CoopMessages.MAX_DATAGRAM_SECTIONS,
                CoopMessages.parseDatagram(CoopMessages.datagram("token", "sender",
                                CoopMessages.Type.NPC_FLEET_MOTION,
                                tooMany.subList(0, CoopMessages.MAX_DATAGRAM_SECTIONS)))
                        .sections().size());
    }

    @Test
    void c2_theDatagramHeaderCarriesTheFirstSectionsEpochAndChunk() {
        String encoded = CoopMessages.datagram("0123456789abcdef", "fedcba9876543210",
                CoopMessages.Type.NPC_FLEET_MOTION, 41L, 400L, 3, "body");

        CoopMessages.DatagramHeader header = CoopMessages.parseDatagramHeader(encoded);

        assertEquals(41L, header.epoch());
        assertEquals(3, header.chunk(), "the TCP fallback keys its coalescing on this");

        // Redundancy's two-section form: the header reports the OLDEST section, which is the one the
        // envelope leads with, so the key is stable across a datagram and its redundant predecessor.
        String withPrevious = CoopMessages.datagram("0123456789abcdef", "fedcba9876543210",
                CoopMessages.Type.NPC_FLEET_MOTION,
                List.of(new CoopMessages.DatagramSection(40L, 300L, 3, "prev"),
                        new CoopMessages.DatagramSection(41L, 400L, 3, "cur")));
        assertEquals(3, CoopMessages.parseDatagramHeader(withPrevious).chunk());
        assertEquals(40L, CoopMessages.parseDatagramHeader(withPrevious).epoch());
    }

    @Test
    void c2_aHeaderWithAnUnparseableSectionStampIsMalformed() {
        assertThrows(IllegalArgumentException.class, () -> CoopMessages.parseDatagramHeader(
                "token\u001fsender\u001fFLEET_SNAPSHOT\u001fnot-a-number\u001f2\u001f0\u001fbody"));
        assertThrows(IllegalArgumentException.class, () -> CoopMessages.parseDatagramHeader(
                "token\u001fsender\u001fFLEET_SNAPSHOT\u001f1\u001f2\u001fnot-a-chunk\u001fbody"));
        // A section stamp that is cut short is not a datagram this transport emits either.
        assertThrows(IllegalArgumentException.class, () -> CoopMessages.parseDatagramHeader(
                "token\u001fsender\u001fFLEET_SNAPSHOT\u001f1\u001f2"));
    }

    // ---- Phase 20.1 wire token ------------------------------------------------------------------

    @Test
    void wireTokenIsSixteenLowercaseHexCharactersAndDeterministic() {
        String token = CoopMessages.wireToken("2f2c9a10-0d3c-4f2a-9b6f-6d0a1e5c8b77");

        assertEquals(CoopMessages.WIRE_TOKEN_CHARS, token.length());
        assertTrue(token.matches("[0-9a-f]{16}"), "token must be lowercase hex: " + token);
        assertEquals(token, CoopMessages.wireToken("2f2c9a10-0d3c-4f2a-9b6f-6d0a1e5c8b77"),
                "the same id must always derive the same token — both peers derive it independently");
    }

    @Test
    void wireTokenSeparatesDifferentIdsAndTolerantOfNull() {
        assertNotEquals(CoopMessages.wireToken("session-a"), CoopMessages.wireToken("session-b"));
        assertEquals(CoopMessages.WIRE_TOKEN_CHARS, CoopMessages.wireToken(null).length());
    }

    /** The token is the first 16 hex of SHA-256(id) — pinned so a future refactor cannot drift it. */
    @Test
    void wireTokenIsThePrefixOfTheSha256OfTheId() {
        assertEquals(coop.handshake.CoopChecksum.sha256Text("session-a").substring(0, 16),
                CoopMessages.wireToken("session-a"));
    }

    // ---- Phase 20.5 TCP senderId ----------------------------------------------------------------

    @Test
    void tcpEnvelopeCarriesSenderIdAndDecodesMissingOnesAsNull() {
        CoopMessages.Message stamped =
                CoopMessages.ping("session-a", 1L, 1000L).withSenderId("player-1");

        CoopMessages.Message decoded = CoopMessages.decode(CoopMessages.encode(stamped));
        assertEquals("player-1", decoded.senderId());

        // Every factory builds an unstamped message; that has to survive the round trip as null
        // rather than as the string "null" or a decode failure.
        CoopMessages.Message unstamped = CoopMessages.decode(
                CoopMessages.encode(CoopMessages.ping("session-a", 2L, 1000L)));
        assertNull(unstamped.senderId());
    }

    @Test
    void withSenderIdLeavesAnAlreadyStampedMessageAlone() {
        CoopMessages.Message stamped =
                CoopMessages.ping("session-a", 1L, 1000L).withSenderId("player-1");

        assertEquals("player-1", stamped.withSenderId("player-2").senderId());
        assertNull(CoopMessages.ping("session-a", 1L, 1000L).withSenderId(null).senderId());
    }

    // ---- Phase 20.1 M2 ---------------------------------------------------------------------------

    @Test
    void linkStatusRoundTripsEveryFieldTheFallbackRuleReadsOff() {
        CoopMessages.Message message = CoopMessages.linkStatus("session-a", 4L, 1234L,
                new CoopLinkQuality.Snapshot(87, 210, 4, false, 1500L, 12_000L),
                CoopLinkQuality.TRANSPORT_TCP_FALLBACK,
                new CoopDatagramStats(0L, 5L, 6L, 0L, 0L, 0L, 7L, 0L, 0L, 8L, 0L, 9L, 0L, 3L, 4L, 0L, 0L, ""));

        CoopMessages.LinkStatus parsed =
                CoopMessages.parseLinkStatus(CoopMessages.decode(CoopMessages.encode(message)));

        assertEquals(87, parsed.rttMillis());
        assertEquals(210, parsed.p95RttMillis());
        assertEquals(4, parsed.lossPercent());
        assertFalse(parsed.udpInboundOk());
        assertEquals(CoopLinkQuality.TRANSPORT_TCP_FALLBACK, parsed.transport());
        assertEquals(1500L, parsed.tcpSilenceMillis());
        assertEquals(5L, parsed.droppedTokenMismatch());
        assertEquals(6L, parsed.droppedForeignSource());
        assertEquals(7L, parsed.pathValidations());
        assertEquals(8L, parsed.icmpTransients());
    }

    @Test
    void anUnmeasuredRttTravelsAsMinusOneRatherThanZero() {
        CoopMessages.Message message = CoopMessages.linkStatus("session-a", 4L, 1234L,
                new CoopLinkQuality.Snapshot(null, null, 0, true, 0L, 0L),
                CoopLinkQuality.TRANSPORT_UDP,
                new CoopDatagramStats(0L, 0L, 0L, 0L, 0L, 0L, 0L, 0L, 0L, 0L, 0L, 0L, 0L, 0L, 0L, 0L, 0L, ""));

        CoopMessages.LinkStatus parsed = CoopMessages.parseLinkStatus(message);

        assertEquals(-1, parsed.rttMillis());
        assertEquals(-1, parsed.p95RttMillis());
        assertTrue(parsed.udpInboundOk());
    }

    // ---- Phase 29 M2: the announced cadence tier -------------------------------------------------

    @Test
    void theAnnouncedCadenceTierRoundTrips() {
        CoopMessages.Message message = CoopMessages.linkStatus("session-a", 4L, 1234L,
                new CoopLinkQuality.Snapshot(20, 30, 0, true, 0L, 0L),
                CoopLinkQuality.TRANSPORT_UDP, CoopCadenceTier.FLOOR.hz(),
                new CoopDatagramStats(0L, 0L, 0L, 0L, 0L, 0L, 0L, 0L, 0L, 0L, 0L, 0L, 0L, 0L, 0L, 0L, 0L, ""));

        CoopMessages.LinkStatus parsed =
                CoopMessages.parseLinkStatus(CoopMessages.decode(CoopMessages.encode(message)));

        assertEquals(5, parsed.cadenceHz());
        assertEquals(CoopCadenceTier.FLOOR, parsed.cadenceTier());
    }

    @Test
    void aLinkStatusWithoutTheCadenceFieldParsesAsTheDefaultTier() {
        // Byte-for-byte what a pre-Phase-29-M2 peer puts on the wire: every field but cadenceHz.
        CoopMessages.Message legacy = new CoopMessages.Message(CoopMessages.Type.LINK_STATUS,
                "session-a", 4L, 1234L,
                "{\"rttMillis\":40,\"p95RttMillis\":60,\"lossPercent\":1,\"udpInboundOk\":\"true\","
                        + "\"transport\":\"UDP\",\"tcpSilenceMillis\":10,\"droppedTokenMismatch\":0,"
                        + "\"droppedForeignSource\":0,\"pathValidations\":0,\"icmpTransients\":0,"
                        + "\"escalatedToTcp\":0}");

        CoopMessages.LinkStatus parsed = CoopMessages.parseLinkStatus(legacy);

        assertEquals(10, parsed.cadenceHz(),
                "field absent and 10 Hz are the same statement about that peer");
        assertEquals(CoopCadenceTier.DEFAULT, parsed.cadenceTier());
    }

    /**
     * The wrapped payload contains unit separators and can contain newlines; both would break the
     * JSON line framing if the escape were not exact.
     */
    @Test
    void aStateDatagramSurvivesTheJsonLineFramingByteForByte() {
        String datagram = CoopMessages.datagram("token", "sender",
                CoopMessages.Type.FLEET_SNAPSHOT, 9L, 1L, "body\nwithseparators\"and quotes\"");

        CoopMessages.Message message = CoopMessages.stateDatagram("session-a", 3L, 100L, datagram);
        String decoded = CoopMessages.parseStateDatagram(
                CoopMessages.decode(CoopMessages.encode(message)));

        assertEquals(datagram, decoded);
        assertFalse(CoopMessages.encode(message).contains("\n"), "the frame must stay one line");
        assertEquals(CoopMessages.Type.FLEET_SNAPSHOT,
                CoopMessages.parseDatagramHeader(decoded).type());
    }

    // ---- Phase 20.2 session resume ----------------------------------------------------------------

    @Test
    void aResumeRequestCarriesTheSessionInBothTheEnvelopeAndThePayload() {
        CoopMessages.Message decoded = CoopMessages.decode(CoopMessages.encode(
                CoopMessages.sessionResumeRequest("session-a", 5L, 9000L, "guest-player")));

        assertEquals(CoopMessages.Type.SESSION_RESUME_REQUEST, decoded.type());
        assertEquals("session-a", decoded.sessionId());
        assertEquals(5L, decoded.seq());
        assertEquals(9000L, decoded.sentAtMillis());
        // The payload copy is what the host's grace check compares, deliberately independent of the
        // envelope so the check cannot start passing by accident if envelope handling changes.
        assertEquals("session-a", CoopMessages.parseResumeSessionId(decoded));
        assertEquals("guest-player", CoopMessages.parseResumePlayerId(decoded));
    }

    @Test
    void aResumeRequestRefusesToBeBuiltWithoutBothIdentities() {
        assertThrows(RuntimeException.class,
                () -> CoopMessages.sessionResumeRequest(null, 1L, 0L, "guest-player"));
        assertThrows(RuntimeException.class,
                () -> CoopMessages.sessionResumeRequest("session-a", 1L, 0L, " "));
    }

    @Test
    void aResumeAcceptNamesTheSessionItIsHandingBack() {
        CoopMessages.Message decoded = CoopMessages.decode(CoopMessages.encode(
                CoopMessages.sessionResumeAccept("session-a", 6L, 9100L)));

        assertEquals(CoopMessages.Type.SESSION_RESUME_ACCEPT, decoded.type());
        assertEquals("session-a", CoopMessages.parseResumeSessionId(decoded));
    }

    @Test
    void aResumeRejectCarriesItsReasonAndToleratesHavingNoSession() {
        CoopMessages.Message decoded = CoopMessages.decode(CoopMessages.encode(
                CoopMessages.sessionResumeReject(null, 7L, 9200L, "session id does not match")));

        assertEquals(CoopMessages.Type.SESSION_RESUME_REJECT, decoded.type());
        assertNull(decoded.sessionId(), "a host may be rejecting a session it never heard of");
        assertEquals("session id does not match", CoopMessages.parseResumeRejectReason(decoded));
        assertEquals("", CoopMessages.parseResumeRejectReason(CoopMessages.decode(CoopMessages.encode(
                CoopMessages.sessionResumeReject("session-a", 8L, 9300L, null)))));
    }

    // ---- Phase 21: lobby / ready-up ----------------------------------------------------------------

    @Test
    void aReadyStateRoundTripsItsPhaseAndFlag() {
        CoopMessages.Message decoded = CoopMessages.decode(CoopMessages.encode(
                CoopMessages.readyState("session-a", 11L, 9400L, "SNAPSHOT_APPLIED", true)));

        assertEquals(CoopMessages.Type.READY_STATE, decoded.type());
        CoopMessages.ReadyState state = CoopMessages.parseReadyState(decoded);
        assertEquals("SNAPSHOT_APPLIED", state.phase());
        assertTrue(state.ready());

        CoopMessages.ReadyState notReady = CoopMessages.parseReadyState(CoopMessages.decode(
                CoopMessages.encode(CoopMessages.readyState("session-a", 12L, 9401L, "READY", false))));
        assertFalse(notReady.ready());
    }

    @Test
    void aLobbyStatusRoundTripsTheWholeRoster() {
        List<CoopMessages.LobbyPlayer> players = List.of(
                new CoopMessages.LobbyPlayer("host-1", "Alice", "READY", true, -1L, ""),
                new CoopMessages.LobbyPlayer("guest-1", "Bob | the second", "SNAPSHOT_APPLIED", false,
                        42_000L, "Mod mismatch"));

        CoopMessages.Message decoded = CoopMessages.decode(CoopMessages.encode(
                CoopMessages.lobbyStatus("session-a", 13L, 9500L, players, 1_500L, false,
                        "the host changed a setting", 61_000L)));

        assertEquals(CoopMessages.Type.LOBBY_STATUS, decoded.type());
        CoopMessages.LobbyStatus status = CoopMessages.parseLobbyStatus(decoded);
        assertEquals(players, status.players(), "order is fixed: host first, then join order");
        assertEquals(1_500L, status.countdownRemainingMillis());
        assertFalse(status.released());
        assertEquals("the host changed a setting", status.resetReason());
        assertEquals(61_000L, status.elapsedMillis());
    }

    @Test
    void aLobbyStatusWithNobodyInItAndNoCountdownDecodesCleanly() {
        CoopMessages.LobbyStatus status = CoopMessages.parseLobbyStatus(CoopMessages.decode(
                CoopMessages.encode(CoopMessages.lobbyStatus("session-a", 14L, 9600L, List.of(),
                        -1L, true, null, 0L))));

        assertEquals(List.of(), status.players());
        assertEquals(-1L, status.countdownRemainingMillis());
        assertTrue(status.released());
        assertEquals("", status.resetReason());
    }

    @Test
    void oneMalformedRosterRowDoesNotCostTheWholeRoster() {
        // A newer peer with a shorter row, or a truncated line: the rest must still render.
        List<CoopMessages.LobbyPlayer> decoded =
                CoopMessages.decodeLobbyPlayers("host-1|Alice|READY|true|-1|\nbroken-row\n");

        assertEquals(1, decoded.size());
        assertEquals("host-1", decoded.get(0).playerId());
    }

    // ---- SESSION_STATS + SHIP_LOST -----------------------------------------------------------------

    @Test
    void sessionStatsCarriesTheCodecPayloadVerbatimWithNoDoubleEscaping() {
        CoopSessionStats stats = new CoopSessionStats();
        stats.notePlayer("host-1", "Alice");
        stats.noteFleetsDestroyed(3);
        stats.noteDaysElapsed(12.5f);
        stats.noteShipLost("host-1", "Wolf \"Fang\" Mk.II", "FRIGATE", "Corvus\\Ward", 12.5f, "combat");
        String payload = CoopSessionStatsCodec.encodePayload(stats);

        CoopMessages.Message decoded = CoopMessages.decode(CoopMessages.encode(
                CoopMessages.sessionStats("session-a", 20L, 10_000L, payload)));

        assertEquals(CoopMessages.Type.SESSION_STATS, decoded.type());
        assertEquals("session-a", decoded.sessionId());
        assertEquals(payload, decoded.payloadJson(), "the payload rides the wire byte for byte");

        CoopSessionStats restored = CoopSessionStatsCodec.decodePayload(decoded.payloadJson());
        assertEquals(3L, restored.fleetsDestroyedTeam());
        assertEquals(12.5f, restored.daysElapsed());
        assertEquals(1, restored.shipLossLedger().size());
        CoopSessionStats.ShipLoss loss = restored.shipLossLedger().get(0);
        assertEquals("host-1", loss.playerId());
        assertEquals("Wolf \"Fang\" Mk.II", loss.hullName());
        assertEquals("Corvus\\Ward", loss.systemName());
        assertEquals("combat", loss.cause());
    }

    @Test
    void sessionStatsWithANullOrBlankPayloadYieldsEmptyObjectInsteadOfThrowing() {
        CoopMessages.Message fromNull = CoopMessages.sessionStats("session-a", 21L, 10_100L, null);
        CoopMessages.Message fromBlank = CoopMessages.sessionStats("session-a", 22L, 10_200L, "   ");

        assertEquals("{}", fromNull.payloadJson());
        assertEquals("{}", fromBlank.payloadJson());
    }

    @Test
    void shipLostRoundTripsHullNameWithQuoteAndBackslashAndEmptyCause() {
        CoopMessages.Message message = CoopMessages.shipLost("session-a", 23L, 10_300L, "guest-1",
                "Hyperion \"Reaper\" \\Prime", "CRUISER", "Askonia", 47.25f, "");

        CoopMessages.Message decoded = CoopMessages.decode(CoopMessages.encode(message));
        assertEquals(CoopMessages.Type.SHIP_LOST, decoded.type());

        CoopMessages.ShipLost shipLost = CoopMessages.parseShipLost(decoded);
        assertEquals("guest-1", shipLost.playerId());
        assertEquals("Hyperion \"Reaper\" \\Prime", shipLost.hullName());
        assertEquals("CRUISER", shipLost.hullClass());
        assertEquals("Askonia", shipLost.systemName());
        assertEquals(47.25f, shipLost.day());
        assertEquals("", shipLost.cause());
    }

    @Test
    void shipLostWithAMalformedDayFallsBackToZeroInsteadOfThrowing() {
        CoopMessages.Message malformed = new CoopMessages.Message(CoopMessages.Type.SHIP_LOST,
                "session-a", 24L, 10_400L,
                "{\"playerId\":\"guest-1\",\"hullName\":\"Wolf\",\"hullClass\":\"FRIGATE\","
                        + "\"systemName\":\"Askonia\",\"day\":\"not-a-number\",\"cause\":\"combat\"}");

        CoopMessages.ShipLost shipLost = CoopMessages.parseShipLost(malformed);

        assertEquals(0f, shipLost.day());
        assertEquals("guest-1", shipLost.playerId());
    }

    // Note (per task instructions): CoopNetPump.allowedDuringReconnectGrace is a private method, so
    // it is not reachable from this test even though both classes share the coop.net package
    // (private members are class-private, not package-private). Not asserted here; verified by
    // reading CoopNetPump.java instead — SESSION_STATS and SHIP_LOST are absent from its
    // allowedDuringReconnectGrace switch.

    // ---- Phase 28 milestone 2: OPTIONS_SNAPSHOT ---------------------------------------------------

    @Test
    void optionsSnapshotRoundTripsThroughTheEnvelope() {
        java.util.Map<String, String> values = new java.util.LinkedHashMap<>();
        values.put(coop.config.CoopOptionsRegistry.PAUSE_ON_GUEST_SCREENS, "false");
        values.put(coop.config.CoopOptionsRegistry.MAX_GUESTS, "1");
        values.put(coop.config.CoopOptionsRegistry.INCOME_SPLIT, "host-banks");

        CoopMessages.Message message = CoopMessages.optionsSnapshot("session-a", 21L, 4200L,
                values, 6, coop.config.CoopOptionsRegistry.PAUSE_ON_GUEST_SCREENS);
        CoopMessages.OptionsSnapshot decoded = CoopMessages.parseOptionsSnapshot(
                CoopMessages.decode(CoopMessages.encode(message)));

        assertEquals(CoopMessages.Type.OPTIONS_SNAPSHOT, message.type());
        assertEquals(values, decoded.values());
        assertEquals(6, decoded.policyVersion());
        assertEquals(coop.config.CoopOptionsRegistry.PAUSE_ON_GUEST_SCREENS, decoded.changedKey());
    }

    @Test
    void optionsAppliedRoundTripsThroughTheEnvelope() {
        CoopMessages.Message message = CoopMessages.optionsApplied("session-a", 22L, 4300L, 7);
        CoopMessages.OptionsApplied decoded = CoopMessages.parseOptionsApplied(
                CoopMessages.decode(CoopMessages.encode(message)));

        assertEquals(CoopMessages.Type.OPTIONS_APPLIED, message.type());
        assertEquals(7, decoded.policyVersion());
    }

    @Test
    void optionsSnapshotCarriesAnEmptyChangedKeyForTheEstablishBroadcast() {
        CoopMessages.OptionsSnapshot decoded = CoopMessages.parseOptionsSnapshot(
                CoopMessages.optionsSnapshot("session-a", 1L, 10L, Map.of(), 1, null));

        assertEquals("", decoded.changedKey());
        assertTrue(decoded.values().isEmpty());
        assertEquals(1, decoded.policyVersion());
    }

    @Test
    void optionsSnapshotIgnoresBookkeepingFieldsAsValues() {
        CoopMessages.OptionsSnapshot decoded = CoopMessages.parseOptionsSnapshot(
                CoopMessages.optionsSnapshot("session-a", 2L, 20L,
                        Map.of(coop.config.CoopOptionsRegistry.LOOT_SPLIT, "equal"), 3, ""));

        assertEquals(Map.of(coop.config.CoopOptionsRegistry.LOOT_SPLIT, "equal"), decoded.values());
        assertFalse(decoded.values().containsKey("policyVersion"));
        assertFalse(decoded.values().containsKey("changedKey"));
    }

    @Test
    void optionsSnapshotSurvivesAValueWithQuotesInIt() {
        CoopMessages.OptionsSnapshot decoded = CoopMessages.parseOptionsSnapshot(
                CoopMessages.decode(CoopMessages.encode(CoopMessages.optionsSnapshot(
                        "session-a", 3L, 30L,
                        Map.of(coop.config.CoopOptionsRegistry.PARTNER_COLOR, "a \"quoted\" value"),
                        2, coop.config.CoopOptionsRegistry.PARTNER_COLOR))));

        assertEquals("a \"quoted\" value",
                decoded.values().get(coop.config.CoopOptionsRegistry.PARTNER_COLOR));
    }

    // ---- Phase 32 addition B: CREDITS_GRANT ------------------------------------------------------

    @Test
    void creditsGrantRoundTripsThroughTheWire() {
        CoopMessages.Message message = CoopMessages.creditsGrant("session-a", 11L, 1234L,
                "player-7-42", 25_000, "gift");

        assertEquals("{\"ledgerId\":\"player-7-42\",\"amount\":25000,\"reason\":\"gift\"}",
                message.payloadJson());

        CoopMessages.CreditsGrant parsed =
                CoopMessages.parseCreditsGrant(CoopMessages.decode(CoopMessages.encode(message)));

        assertEquals("player-7-42", parsed.ledgerId());
        assertEquals(25_000, parsed.amount());
        assertEquals("gift", parsed.reason());
    }

    @Test
    void creditsGrantCarriesPhase34sBountyReasonUnchanged() {
        // The reason field is deliberately free text: Phase 34 reuses this message for bounty
        // payouts and must not need a codec change to do it.
        CoopMessages.CreditsGrant parsed = CoopMessages.parseCreditsGrant(
                CoopMessages.decode(CoopMessages.encode(CoopMessages.creditsGrant(
                        "session-a", 12L, 1235L, "e0f1-uuid", 180_000, "bounty:pirate_9"))));

        assertEquals("bounty:pirate_9", parsed.reason());
        assertEquals(180_000, parsed.amount());
    }

    @Test
    void creditsGrantRejectsANonPositiveAmountAtConstruction() {
        assertThrows(IllegalArgumentException.class, () ->
                CoopMessages.creditsGrant("session-a", 1L, 0L, "ledger-1", 0, "gift"));
        assertThrows(IllegalArgumentException.class, () ->
                CoopMessages.creditsGrant("session-a", 1L, 0L, "ledger-1", -5, "gift"));
        assertThrows(IllegalArgumentException.class, () ->
                CoopMessages.creditsGrant("session-a", 1L, 0L, "ledger-1",
                        CoopMessages.MAX_CREDITS_GRANT + 1, "gift"));
    }

    @Test
    void creditsGrantRequiresALedgerIdAndAReason() {
        assertThrows(IllegalArgumentException.class, () ->
                CoopMessages.creditsGrant("session-a", 1L, 0L, " ", 100, "gift"));
        assertThrows(IllegalArgumentException.class, () ->
                CoopMessages.creditsGrant("session-a", 1L, 0L, "ledger-1", 100, ""));
    }

    @Test
    void aMalformedCreditsGrantThrowsRatherThanCreditingAGuessedAmount() {
        CoopMessages.Message noAmount = new CoopMessages.Message(CoopMessages.Type.CREDITS_GRANT,
                "session-a", 1L, 0L, "{\"ledgerId\":\"ledger-1\",\"reason\":\"gift\"}");
        assertThrows(IllegalArgumentException.class, () -> CoopMessages.parseCreditsGrant(noAmount));

        CoopMessages.Message negative = new CoopMessages.Message(CoopMessages.Type.CREDITS_GRANT,
                "session-a", 1L, 0L,
                "{\"ledgerId\":\"ledger-1\",\"amount\":-3,\"reason\":\"gift\"}");
        assertThrows(IllegalArgumentException.class, () -> CoopMessages.parseCreditsGrant(negative));

        CoopMessages.Message absurd = new CoopMessages.Message(CoopMessages.Type.CREDITS_GRANT,
                "session-a", 1L, 0L,
                "{\"ledgerId\":\"ledger-1\",\"amount\":9999999999,\"reason\":\"gift\"}");
        assertThrows(IllegalArgumentException.class, () -> CoopMessages.parseCreditsGrant(absurd));
    }

    /**
     * Credit red-team P2-2. The reason is a wire string the sender picks; nothing downstream reads
     * past its prefix, so an unbounded one is only a way to fill a frame. Truncated, not rejected:
     * a caller with a runaway id is a cosmetic bug and dropping the money over it would not be.
     */
    @Test
    void aCreditsGrantReasonIsCappedOnTheWayOutAndOnTheWayIn() {
        String long_ = "bounty:" + "x".repeat(200);

        CoopMessages.Message message = CoopMessages.creditsGrant("session-a", 1L, 0L,
                "ledger-1", 100, long_);

        CoopMessages.CreditsGrant sent = CoopMessages.parseCreditsGrant(message);
        assertEquals(CoopMessages.MAX_CREDITS_REASON_CHARS, sent.reason().length());
        assertTrue(sent.reason().startsWith("bounty:"), sent.reason());

        // A peer that ignores the cap cannot put an unbounded string in front of the receiver either.
        CoopMessages.Message fromAPeerThatIgnoredIt = new CoopMessages.Message(
                CoopMessages.Type.CREDITS_GRANT, "session-a", 1L, 0L,
                "{\"ledgerId\":\"ledger-1\",\"amount\":100,\"reason\":\"" + "y".repeat(500) + "\"}");

        assertEquals(CoopMessages.MAX_CREDITS_REASON_CHARS,
                CoopMessages.parseCreditsGrant(fromAPeerThatIgnoredIt).reason().length());
    }

    // ---- 0.1.1 reliable delivery -----------------------------------------------------------------

    @Test
    void aReliableAckRoundTripsItsSeqsInOrder() {
        CoopMessages.Message ack = CoopMessages.reliableAck("session-a", 12L, 4_000L,
                List.of(9L, 3L, 3_000_000_000L));

        assertEquals("{\"seqs\":[9,3,3000000000]}", ack.payloadJson());

        CoopMessages.Message decoded = CoopMessages.decode(CoopMessages.encode(ack));

        assertEquals(CoopMessages.Type.RELIABLE_ACK, decoded.type());
        assertEquals(List.of(9L, 3L, 3_000_000_000L), CoopMessages.parseReliableAckSeqs(decoded),
                "order is the sender's, and a seq past 2^31 must survive as a long");
    }

    @Test
    void aReliableAckRefusesToCarryMoreThanTheChunkCapOrNothingAtAll() {
        List<Long> tooMany = new ArrayList<>();
        for (long seq = 0; seq <= CoopMessages.MAX_RELIABLE_ACK_SEQS; seq++) {
            tooMany.add(seq);
        }

        assertThrows(IllegalArgumentException.class,
                () -> CoopMessages.reliableAck("session-a", 1L, 0L, tooMany));
        assertThrows(IllegalArgumentException.class,
                () -> CoopMessages.reliableAck("session-a", 1L, 0L, List.of()));

        // Exactly at the cap is fine - that is the chunk size the sender aims for.
        List<Long> atTheCap = tooMany.subList(0, CoopMessages.MAX_RELIABLE_ACK_SEQS);
        assertEquals(CoopMessages.MAX_RELIABLE_ACK_SEQS, CoopMessages.parseReliableAckSeqs(
                CoopMessages.reliableAck("session-a", 1L, 0L, atTheCap)).size());
    }

    /** A peer that ignores the cap, and one that sends something that is not a list of integers. */
    @Test
    void aMalformedReliableAckThrowsRatherThanBeingHalfRead() {
        StringBuilder oversized = new StringBuilder("{\"seqs\":[0");
        for (int i = 1; i <= CoopMessages.MAX_RELIABLE_ACK_SEQS; i++) {
            oversized.append(',').append(i);
        }
        oversized.append("]}");
        CoopMessages.Message tooMany = new CoopMessages.Message(CoopMessages.Type.RELIABLE_ACK,
                "session-a", 1L, 0L, oversized.toString());
        assertThrows(IllegalArgumentException.class,
                () -> CoopMessages.parseReliableAckSeqs(tooMany));

        CoopMessages.Message notAList = new CoopMessages.Message(CoopMessages.Type.RELIABLE_ACK,
                "session-a", 1L, 0L, "{\"seqs\":7}");
        assertThrows(IllegalArgumentException.class,
                () -> CoopMessages.parseReliableAckSeqs(notAList));

        CoopMessages.Message notIntegers = new CoopMessages.Message(CoopMessages.Type.RELIABLE_ACK,
                "session-a", 1L, 0L, "{\"seqs\":[\"3\"]}");
        assertThrows(IllegalArgumentException.class,
                () -> CoopMessages.parseReliableAckSeqs(notIntegers));
    }

    /**
     * The membership is pinned type-by-type in {@code CoopMessageTypePolicyTest}. What this asserts
     * is the answer at the ends that cost real money and real cargo in the live smoke, so a reader
     * of this file sees the point of the set without opening another one.
     */
    @Test
    void theReliableSetCoversTheEventsTheLiveSmokeLost() {
        assertTrue(CoopMessages.isReliableOneShot(CoopMessages.Type.MARKET_TXN));
        assertTrue(CoopMessages.isReliableOneShot(CoopMessages.Type.CREDITS_GRANT));
        assertTrue(CoopMessages.isReliableOneShot(CoopMessages.Type.WORLD_DELTA));

        assertFalse(CoopMessages.isReliableOneShot(CoopMessages.Type.TIME_SNAPSHOT),
                "a snapshot's producer sends another one");
        assertFalse(CoopMessages.isReliableOneShot(CoopMessages.Type.MISSION_CLAIM_REQUEST),
                "a request resent after its local timeout would be accepted by nobody's rules");
        assertFalse(CoopMessages.isReliableOneShot(CoopMessages.Type.MARKET_SNAPSHOT),
                "scoped to one open of one market");
    }

    // ---- 0.1.1: the coordinated save answers back -------------------------------------------------

    @Test
    void aSaveCheckpointResultRoundTripsAllThreeOutcomes() {
        for (String outcome : List.of(CoopMessages.CHECKPOINT_RESULT_SAVED,
                CoopMessages.CHECKPOINT_RESULT_DEFERRED,
                CoopMessages.CHECKPOINT_RESULT_ABANDONED)) {
            CoopMessages.Message result = CoopMessages.saveCheckpointResult("session-a", 3L, 500L,
                    42L, outcome, 7_500L);

            assertEquals("{\"checkpointId\":42,\"outcome\":\"" + outcome
                    + "\",\"waitedMillis\":7500}", result.payloadJson());

            CoopMessages.Message decoded = CoopMessages.decode(CoopMessages.encode(result));
            assertEquals(CoopMessages.Type.SAVE_CHECKPOINT_RESULT, decoded.type());
            assertEquals(42L, CoopMessages.parseCheckpointResultId(decoded));
            assertEquals(outcome, CoopMessages.parseCheckpointResultOutcome(decoded));
            assertEquals(7_500L, CoopMessages.parseCheckpointResultWaitedMillis(decoded));
        }
    }

    /**
     * The receiver picks a feed line off {@code outcome}, so an unknown value must not reach the
     * wire: rendering "their save caught up" for a save that never happened is the exact failure the
     * message exists to end.
     */
    @Test
    void aSaveCheckpointResultRefusesAnOutcomeNobodyCanRender() {
        assertThrows(IllegalArgumentException.class, () -> CoopMessages.saveCheckpointResult(
                "session-a", 1L, 0L, 1L, "maybe", 0L));
        assertThrows(IllegalArgumentException.class, () -> CoopMessages.saveCheckpointResult(
                "session-a", 1L, 0L, 1L, null, 0L));
    }

    @Test
    void aSaveCheckpointResultFloorsANegativeWaitAndSurvivesAPeerThatOmitsIt() {
        assertEquals(0L, CoopMessages.parseCheckpointResultWaitedMillis(
                CoopMessages.saveCheckpointResult("session-a", 1L, 0L, 1L,
                        CoopMessages.CHECKPOINT_RESULT_SAVED, -5L)));

        CoopMessages.Message withoutTheField = CoopMessages.decode(CoopMessages.encode(
                new CoopMessages.Message(CoopMessages.Type.SAVE_CHECKPOINT_RESULT, "session-a", 1L,
                        0L, "{\"checkpointId\":9,\"outcome\":\"saved\"}")));
        assertEquals(0L, CoopMessages.parseCheckpointResultWaitedMillis(withoutTheField));
        assertEquals(9L, CoopMessages.parseCheckpointResultId(withoutTheField));
    }

    // ---- 0.1.1: a deliberate departure ------------------------------------------------------------

    @Test
    void aSessionLeaveRoundTripsItsReason() {
        CoopMessages.Message leave = CoopMessages.sessionLeave("session-a", 5L, 900L,
                CoopMessages.LEAVE_REASON_MENU);

        assertEquals("{\"reason\":\"menu\"}", leave.payloadJson());

        CoopMessages.Message decoded = CoopMessages.decode(CoopMessages.encode(leave));
        assertEquals(CoopMessages.Type.SESSION_LEAVE, decoded.type());
        assertEquals("session-a", decoded.sessionId());
        assertEquals(CoopMessages.LEAVE_REASON_MENU,
                CoopMessages.parseSessionLeaveReason(decoded));
    }

    /**
     * The exit path writes this from a JVM shutdown hook, on a process that may already have torn its
     * session record down. A leave with no session id is still worth more to the partner than sixty
     * seconds of silence, so this is the one session message whose id is nullable.
     */
    @Test
    void aSessionLeaveIsAllowedWithoutASessionId() {
        CoopMessages.Message leave = CoopMessages.sessionLeave(null, 1L, 0L,
                CoopMessages.LEAVE_REASON_EXIT);

        assertNull(leave.sessionId());
        CoopMessages.Message decoded = CoopMessages.decode(CoopMessages.encode(leave));
        assertEquals(CoopMessages.LEAVE_REASON_EXIT,
                CoopMessages.parseSessionLeaveReason(decoded));
    }

    @Test
    void aSessionLeaveFromAPeerThatNamedNoReasonStillParses() {
        CoopMessages.Message decoded = CoopMessages.decode(CoopMessages.encode(
                new CoopMessages.Message(CoopMessages.Type.SESSION_LEAVE, "session-a", 1L, 0L,
                        "{}")));

        assertEquals("", CoopMessages.parseSessionLeaveReason(decoded));
    }
}
