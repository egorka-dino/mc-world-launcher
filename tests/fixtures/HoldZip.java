import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.zip.ZipFile;

/** Keeps a data pack open like a Minecraft server: `reload` opens it anew and prints its function, `close` lets it go. */
public class HoldZip {
    public static void main(String[] args) throws Exception {
        ZipFile zip = new ZipFile(args[0]);
        System.out.println("open");
        BufferedReader in = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
        for (String line; (line = in.readLine()) != null; ) {
            if (line.equals("reload")) {
                // Minecraft opens the new set of packs first and closes the old one after that.
                ZipFile next = new ZipFile(args[0]);
                zip.close();
                zip = next;
                try (var content = zip.getInputStream(zip.getEntry("data/ns/function/start.mcfunction"))) {
                    System.out.println(new String(content.readAllBytes(), StandardCharsets.UTF_8));
                }
            } else {
                zip.close();
                System.out.println("closed");
            }
        }
    }
}
