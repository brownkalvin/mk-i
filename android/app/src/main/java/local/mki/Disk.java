package local.mki;

import android.content.Context;
import android.util.AtomicFile;
import android.util.Base64;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.*;
import org.json.*;

final class Disk {
  final File root;
  final AtomicFile events;

  Disk(Context c) {
    root = new File(c.getFilesDir(), "objects");
    root.mkdirs();
    events = new AtomicFile(new File(c.getFilesDir(), "events.json"));
  }

  File object(String id) {
    if (!id.matches("[a-f0-9]{64}")) throw new IllegalArgumentException("Invalid object ID");
    return new File(root, id);
  }

  static String hex(byte[] b) {
    StringBuilder s = new StringBuilder();
    for (byte x : b) s.append(String.format(Locale.ROOT, "%02x", x));
    return s.toString();
  }

  synchronized Object call(String method, JSONObject a) throws Exception {
    if (method.equals("events") || method.equals("merge")) {
      JSONArray log;
      try {
        log = new JSONArray(new String(events.readFully(), StandardCharsets.UTF_8));
      } catch (FileNotFoundException e) {
        log = new JSONArray();
      }
      if (method.equals("merge")) {
        Set<String> known = new HashSet<>();
        for (int i = 0; i < log.length(); i++) known.add(log.getJSONObject(i).getString("id"));
        Set<String> removed = new HashSet<>();
        int before = log.length();
        JSONArray ops = a.getJSONArray("ops");
        for (int i = 0; i < ops.length(); i++) {
          JSONObject op = ops.getJSONObject(i);
          if (known.add(op.getString("id"))) {
            log.put(op);
            if ("delete".equals(op.optString("kind"))) removed.add(op.getString("key"));
          }
        }
        if (before != log.length()) {
          FileOutputStream f = events.startWrite();
          try {
            f.write(log.toString().getBytes(StandardCharsets.UTF_8));
            events.finishWrite(f);
          } catch (Exception e) {
            events.failWrite(f);
            throw e;
          }
          for (String key : removed) {
            if (!key.matches("[a-f0-9]{64}")) continue;
            JSONObject latest = null;
            for (int j = 0; j < log.length(); j++) {
              JSONObject op = log.getJSONObject(j);
              String kind = op.optString("kind");
              if (!key.equals(op.optString("key"))
                  || !("track".equals(kind) || "delete".equals(kind))) continue;
              if (latest == null
                  || op.getLong("clock") > latest.getLong("clock")
                  || (op.getLong("clock") == latest.getLong("clock")
                      && op.getString("id").compareTo(latest.getString("id")) > 0)) latest = op;
            }
            if (latest != null && "delete".equals(latest.optString("kind"))) {
              object(key).delete();
              new File(root, key + ".part").delete();
            }
          }
        }
      }
      return log;
    }
    if (method.equals("inventory")) {
      JSONArray arr = new JSONArray();
      String[] names = root.list();
      if (names != null) for (String n : names) if (n.matches("[a-f0-9]{64}")) arr.put(n);
      return arr;
    }
    String id = a.getString("id");
    File f = object(id), part = new File(root, id + ".part");
    if (method.equals("offset"))
      return new JSONObject().put("complete", f.exists()).put("offset", part.length());
    long offset = a.getLong("offset");
    if (method.equals("read")) {
      try (RandomAccessFile in = new RandomAccessFile(f, "r")) {
        long len = in.length();
        if (offset < 0 || offset > len) throw new IOException("Invalid read offset");
        if (offset == len) return "";
        in.seek(offset);
        byte[] chunk = new byte[(int) Math.min(262144, len - offset)];
        in.readFully(chunk);
        return Base64.encodeToString(chunk, Base64.NO_WRAP);
      }
    }
    if (method.equals("write")) {
      if (f.exists()) return true;
      byte[] b = Base64.decode(a.getString("data"), Base64.DEFAULT);
      long size = a.getLong("size");
      if (part.length() > size) {
        part.delete();
        throw new IOException("Transfer offset changed");
      }
      if (part.length() != offset || size < 0 || b.length > 262144 || offset + b.length > size)
        throw new IOException("Transfer offset changed");
      try (FileOutputStream out = new FileOutputStream(part, true)) {
        out.write(b);
      }
      if (part.length() == size) {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        try (InputStream in = new FileInputStream(part)) {
          byte[] buf = new byte[65536];
          int n;
          while ((n = in.read(buf)) != -1) digest.update(buf, 0, n);
        }
        if (!hex(digest.digest()).equals(id)) {
          part.delete();
          throw new IOException("File verification failed");
        }
        if (!part.renameTo(f)) throw new IOException("Could not finish transfer");
      }
      return true;
    }
    throw new IOException("Unknown library method");
  }
}
