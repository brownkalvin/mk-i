package local.mki;

import android.content.*;
import android.net.nsd.*;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.security.*;
import java.security.cert.*;
import java.util.*;
import javax.net.ssl.*;
import org.json.*;

final class Peer {
  final Context ctx;
  final Disk disk;
  volatile String discovered = "", working = "";
  NsdManager.DiscoveryListener listener;

  Peer(Context ctx, Disk disk) {
    this.ctx = ctx;
    this.disk = disk;
    discover();
  }

  JSONObject pair() throws Exception {
    return new JSONObject(ctx.getSharedPreferences("pair", 0).getString("value", "{}"));
  }

  void save(String raw) throws Exception {
    JSONObject p = new JSONObject(raw);
    if (!"mk-i".equals(p.optString("app"))
        || !p.getString("pin").matches("[a-f0-9]{64}")
        || !p.getString("token").matches("[a-f0-9]{64}")
        || p.getJSONArray("hosts").length() == 0
        || p.getInt("port") < 1
        || p.getInt("port") > 65535) throw new IOException("Invalid mk-i pairing code");
    ctx.getSharedPreferences("pair", 0).edit().putString("value", p.toString()).apply();
    working = "";
    discovered = "";
    stop();
    discover();
  }

  void stop() {
    if (listener != null)
      try {
        ctx.getSystemService(NsdManager.class).stopServiceDiscovery(listener);
      } catch (Exception ignored) {
      }
    listener = null;
  }

  void discover() {
    NsdManager nsd = ctx.getSystemService(NsdManager.class);
    listener =
        new NsdManager.DiscoveryListener() {
          public void onDiscoveryStarted(String s) {}

          public void onDiscoveryStopped(String s) {}

          public void onStartDiscoveryFailed(String s, int e) {}

          public void onStopDiscoveryFailed(String s, int e) {}

          public void onServiceLost(NsdServiceInfo s) {}

          public void onServiceFound(NsdServiceInfo s) {
            try {
              if (!s.getServiceName()
                  .startsWith("mk-i-" + pair().getString("pin").substring(0, 12))) return;
              nsd.resolveService(
                  s,
                  new NsdManager.ResolveListener() {
                    public void onResolveFailed(NsdServiceInfo s, int e) {}

                    public void onServiceResolved(NsdServiceInfo s) {
                      if (s.getHost() != null) discovered = s.getHost().getHostAddress();
                    }
                  });
            } catch (Exception ignored) {
            }
          }
        };
    try {
      nsd.discoverServices("_mki._tcp.", NsdManager.PROTOCOL_DNS_SD, listener);
    } catch (Exception ignored) {
    }
  }

  Object remote(String method, JSONObject args) throws Exception {
    JSONObject p = pair();
    final String pin = p.getString("pin");
    LinkedHashSet<String> hosts = new LinkedHashSet<>();
    hosts.add(working);
    hosts.add(discovered);
    JSONArray ips = p.getJSONArray("hosts");
    for (int i = 0; i < ips.length(); i++) hosts.add(ips.getString(i));
    hosts.remove("");
    SSLContext tls = SSLContext.getInstance("TLS");
    tls.init(
        null,
        new TrustManager[] {
          new X509TrustManager() {
            public X509Certificate[] getAcceptedIssuers() {
              return new X509Certificate[0];
            }

            public void checkClientTrusted(X509Certificate[] c, String a)
                throws CertificateException {
              throw new CertificateException();
            }

            public void checkServerTrusted(X509Certificate[] c, String a)
                throws CertificateException {
              try {
                if (c.length > 0
                    && Disk.hex(MessageDigest.getInstance("SHA-256").digest(c[0].getEncoded()))
                        .equals(pin)) return;
              } catch (Exception e) {
                throw new CertificateException(e);
              }
              throw new CertificateException("Laptop certificate mismatch");
            }
          }
        },
        null);
    Exception error = new IOException("Waiting for laptop");
    for (String host : hosts) {
      HttpsURLConnection conn = null;
      try {
        URL url = new URL("https", host, p.getInt("port"), "/api/" + method);
        conn = (HttpsURLConnection) url.openConnection();
        conn.setSSLSocketFactory(tls.getSocketFactory());
        conn.setHostnameVerifier(
            (h, s) -> {
              try {
                return Disk.hex(
                        MessageDigest.getInstance("SHA-256")
                            .digest(s.getPeerCertificates()[0].getEncoded()))
                    .equals(pin);
              } catch (Exception ex) {
                return false;
              }
            });
        conn.setInstanceFollowRedirects(false);
        conn.setConnectTimeout(1800);
        conn.setReadTimeout(20000);
        conn.setRequestMethod("POST");
        conn.setDoOutput(true);
        conn.setRequestProperty("Authorization", "Bearer " + p.getString("token"));
        conn.setRequestProperty("Content-Type", "application/json");
        try (OutputStream out = conn.getOutputStream()) {
          out.write(args.toString().getBytes(StandardCharsets.UTF_8));
        }
        try (BufferedReader in =
            new BufferedReader(
                new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8))) {
          StringBuilder body = new StringBuilder();
          String line;
          while ((line = in.readLine()) != null) body.append(line);
          working = host;
          return new JSONTokener(body.toString()).nextValue();
        }
      } catch (Exception e) {
        error = e;
      } finally {
        if (conn != null) conn.disconnect();
      }
    }
    throw error;
  }

  void transfer(JSONObject a) throws Exception {
    boolean up = a.getBoolean("upload");
    String id = a.getString("id");
    long size = a.getLong("size");
    JSONObject q = new JSONObject().put("id", id).put("size", size);
    JSONObject state = (JSONObject) (up ? remote("offset", q) : disk.call("offset", q));
    if (state.getBoolean("complete")) return;
    for (long pos = state.getLong("offset"); pos < size; ) {
      q.put("offset", pos);
      Object data = up ? disk.call("read", q) : remote("read", q);
      q.put("data", data);
      if (up) remote("write", q);
      else disk.call("write", q);
      q.remove("data");
      pos += Math.min(262144, size - pos);
    }
  }
}
