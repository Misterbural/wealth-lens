package app.wealthlens;

import org.junit.Test;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

public class ServerConfigTest {

    @Test
    public void normalizesPublicDomainsToHttps() {
        assertEquals("https://wealth.example.com", ServerConfig.normalize("wealth.example.com"));
        assertEquals("https://wealth.example.com", ServerConfig.normalize("  Wealth.Example.COM/app#budget  "));
        assertEquals("https://wealth.example.com", ServerConfig.normalize("https://wealth.example.com:443/login"));
        assertEquals("https://wealth.example.com:8443", ServerConfig.normalize("https://wealth.example.com:8443/app"));
    }

    @Test
    public void normalizesLocalLanAddressesToHttp() {
        assertEquals("http://localhost:3000", ServerConfig.normalize("localhost:3000"));
        assertEquals("http://127.0.0.1:3000", ServerConfig.normalize("127.0.0.1:3000/app"));
        assertEquals("http://192.168.1.50:3000", ServerConfig.normalize("192.168.1.50:3000"));
        assertEquals("http://10.0.0.12:3000", ServerConfig.normalize("10.0.0.12:3000"));
        assertEquals("http://172.16.0.9:3000", ServerConfig.normalize("172.16.0.9:3000"));
        assertEquals("http://192.168.1.50", ServerConfig.normalize("http://192.168.1.50:80/"));
    }

    @Test
    public void rejectsInvalidOrUnsafeUrls() {
        assertNull(ServerConfig.normalize(null));
        assertNull(ServerConfig.normalize(""));
        assertNull(ServerConfig.normalize("   "));
        assertNull(ServerConfig.normalize("javascript:alert(1)"));
        assertNull(ServerConfig.normalize("ftp://files.example.com"));
        assertNull(ServerConfig.normalize("https://wealth example.com"));
        assertNull(ServerConfig.normalize("https://"));
    }

    @Test
    public void detectsLinksThatChangeTheServer() {
        String current = "https://wealth.example.com";
        assertFalse(ServerConfig.changesServer(current, null));
        assertFalse(ServerConfig.changesServer(current, ServerConfig.normalize("Wealth.Example.com/app")));
        assertTrue(ServerConfig.changesServer(current, ServerConfig.normalize("https://other.example.org")));
        assertTrue(ServerConfig.changesServer(current, ServerConfig.normalize("http://wealth.example.com")));
        assertTrue(ServerConfig.changesServer(null, current));
    }

    @Test
    public void buildsHealthUrlFromNormalizedBase() {
        assertEquals("https://wealth.example.com/healthz", ServerConfig.healthUrl("https://wealth.example.com"));
        assertEquals("http://192.168.1.50:3000/healthz", ServerConfig.healthUrl("http://192.168.1.50:3000"));
    }
}
