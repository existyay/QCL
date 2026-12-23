package demo;

import java.lang.management.ManagementFactory;
import java.nio.charset.StandardCharsets;
import java.util.UUID;

/** Vega Launcher 实机启动测试夹具：打印 JVM 实际生效的参数，供断言使用。 */
public final class Main {
    public static void main(String[] args) {
        System.out.println("LANG=" + System.getProperty("java.version"));
        System.out.println("MAXHEAP=" + Runtime.getRuntime().maxMemory());
        System.out.println("NATIVES=" + System.getProperty("java.library.path"));
        System.out.println("GCS=" + String.join(" ", ManagementFactory.getRuntimeMXBean().getInputArguments()));
        System.out.println("ARGS=" + String.join("|", args));
        System.out.println("OFFLINE_UUID=" + UUID.nameUUIDFromBytes("OfflinePlayer:Steve".getBytes(StandardCharsets.UTF_8)));
    }
}
