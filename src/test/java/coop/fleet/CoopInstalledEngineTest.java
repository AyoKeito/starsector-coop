package coop.fleet;

import com.fs.starfarer.api.campaign.econ.MarketAPI;
import com.fs.starfarer.api.util.Misc;
import coop.presence.CoopPresenceRegistry;
import coop.testing.InstalledEngine;
import org.json.JSONObject;
import org.junit.jupiter.api.Test;

import java.lang.invoke.MethodHandles;
import java.lang.invoke.MethodType;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.jar.JarFile;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

class CoopInstalledEngineTest {
    @Test
    void modAndForksTargetTheInstalledGame() throws Exception {
        String version = new JSONObject(Files.readString(Path.of("mod_info.json"))).getString("gameVersion");
        assertEquals(CoopPresenceRegistry.PINNED_VERSION, version);
        try (var engine = new JarFile(InstalledEngine.JAR.toFile());
             var launcher = engine.getInputStream(engine.getJarEntry("com/fs/starfarer/StarfarerLauncher.class"))) {
            // Read the same literal as the launcher log without running the native launcher.
            String constants = new String(launcher.readAllBytes(), StandardCharsets.ISO_8859_1);
            assertTrue(constants.contains("Starting Starsector " + version + " launcher"),
                    "The selected game must match " + version + ". Check -PstarsectorCore.");
        }
    }

    @Test
    void bothGuestSystemAdvanceMethodsAcceptThePinnedInputType() {
        String location = InstalledEngine.signatures("com.fs.starfarer.campaign.BaseLocation");
        String args = "(float, " + CoopFullFidelitySystemDriver.ADVANCE_PARAM_CLASS + ");";
        assertTrue(location.contains("public void advance" + args), "BaseLocation.advance");
        assertTrue(location.contains("public void advanceEvenIfPaused" + args), "BaseLocation.advanceEvenIfPaused");
        assertTrue(location.contains("public void setActiveThisFrame(boolean);"), "BaseLocation.setActiveThisFrame");
    }

    @Test
    void forkProvidesTheHeavyIndustryCheckUsedByTheGame() throws Exception {
        MethodHandles.publicLookup().findStatic(Misc.class, "hasFunctionalHeavyIndustry",
                MethodType.methodType(boolean.class, MarketAPI.class));
    }
}
