package coop.testing;

import java.io.PrintWriter;
import java.io.StringWriter;
import java.nio.file.Path;
import java.util.spi.ToolProvider;

/** Some obfuscated method names fail JVM verification. Inspect the class files without loading them. */
public final class InstalledEngine {
    public static final Path JAR = Path.of(System.getProperty("coop.test.engineJar"));

    private InstalledEngine() {
    }

    public static String signatures(String className) {
        ToolProvider javap = ToolProvider.findFirst("javap").orElseThrow();
        StringWriter text = new StringWriter();
        PrintWriter writer = new PrintWriter(text);
        int status = javap.run(writer, writer, "-p", "-classpath", JAR.toString(), className);
        if (status != 0) {
            throw new AssertionError("Could not inspect " + className + " in " + JAR + "\n" + text);
        }
        return text.toString();
    }
}
