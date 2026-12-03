package local.mki;

import android.app.*;
import android.content.*;
import android.database.Cursor;
import android.net.Uri;
import android.os.*;
import android.provider.*;
import android.webkit.*;
import com.google.zxing.integration.android.IntentIntegrator;
import com.google.zxing.integration.android.IntentResult;
import java.io.*;
import java.util.*;
import java.util.concurrent.*;
import org.json.*;

public class MainActivity extends Activity {
  private static final String HOST = "mki.local", ORIGIN = "https://" + HOST;
  private final ExecutorService pool = Executors.newFixedThreadPool(4);
  private final Map<String, Uri> staged = new ConcurrentHashMap<>();
  private WebView web;
  private Disk disk;
  private Peer peer;
  private int waiting;
  private ValueCallback<Uri[]> chooser;

  public void onCreate(Bundle saved) {
    super.onCreate(saved);
    disk = new Disk(this);
    peer = new Peer(this, disk);
    web = new WebView(this);
    setContentView(web);
    web.setBackgroundColor(0xff000000);
    WebSettings settings = web.getSettings();
    settings.setJavaScriptEnabled(true);
    settings.setDomStorageEnabled(true);
    settings.setAllowFileAccess(false);
    settings.setAllowContentAccess(false);
    web.addJavascriptInterface(new Bridge(), "Native");
    web.setWebChromeClient(
        new WebChromeClient() {
          @Override
          public boolean onShowFileChooser(
              WebView view, ValueCallback<Uri[]> cb, FileChooserParams params) {
            if (chooser != null) chooser.onReceiveValue(null);
            chooser = cb;
            String[] types = params != null ? params.getAcceptTypes() : null;
            String mime =
                types != null && types.length == 1 && "image/*".equals(types[0])
                    ? "image/*"
                    : "*/*";
            startActivityForResult(
                new Intent(Intent.ACTION_OPEN_DOCUMENT)
                    .addCategory(Intent.CATEGORY_OPENABLE)
                    .setType(mime),
                103);
            return true;
          }
        });
    web.setWebViewClient(
        new WebViewClient() {
          @Override
          public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
            return true;
          }

          @Override
          public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) {
            Uri u = r.getUrl();
            try {
              if (!HOST.equals(u.getHost()) || !"https".equals(u.getScheme()))
                throw new IOException();
              String path = u.getPath();
              if (path.startsWith("/object/"))
                return new WebResourceResponse(
                    "image/jpeg", null, new FileInputStream(disk.object(path.substring(8))));
              if (path.startsWith("/stage/")) {
                Uri uri = staged.get(path.substring(7));
                if (uri == null) throw new IOException();
                return new WebResourceResponse(
                    getContentResolver().getType(uri),
                    null,
                    getContentResolver().openInputStream(uri));
              }
              String file = path.substring(1);
              if (file.isEmpty()) file = "index.html";
              if (!file.matches("[A-Za-z0-9._-]+")) throw new IOException();
              return new WebResourceResponse(
                  file.endsWith(".html")
                      ? "text/html"
                      : file.endsWith(".css")
                          ? "text/css"
                          : file.endsWith(".svg")
                              ? "image/svg+xml"
                              : file.endsWith(".woff2")
                                  ? "font/woff2"
                                  : "application/javascript",
                  file.endsWith(".woff2") ? null : "utf-8",
                  getAssets().open(file));
            } catch (Exception e) {
              return new WebResourceResponse(
                  "text/plain",
                  "utf-8",
                  404,
                  "Missing",
                  Collections.emptyMap(),
                  new ByteArrayInputStream(new byte[0]));
            }
          }
        });
    web.loadUrl(ORIGIN + "/index.html");
  }

  void result(int id, Object val, Exception err) {
    try {
      String args =
          new JSONArray()
              .put(id)
              .put(err == null ? JSONObject.NULL : err.getMessage())
              .put(val == null ? JSONObject.NULL : val)
              .toString();
      runOnUiThread(() -> web.evaluateJavascript("window.nativeResult?.(..." + args + ")", null));
    } catch (Exception ignored) {
    }
  }

  class Bridge {
    @JavascriptInterface
    public void call(int id, String method, String json) {
      pool.execute(
          () -> {
            try {
              JSONObject a = new JSONObject(json);
              Object value;
              switch (method) {
                case "pick":
                case "pair":
                case "state":
                case "control":
                case "load":
                  runOnUiThread(() -> ui(id, method, a));
                  return;
                case "remote":
                  value = peer.remote(a.getString("method"), a.getJSONObject("args"));
                  break;
                case "paired":
                  value = peer.pair().has("pin");
                  break;
                case "transfer":
                  peer.transfer(a);
                  value = true;
                  break;
                default:
                  value = disk.call(method, a);
              }
              result(id, value, null);
            } catch (Exception e) {
              result(id, null, e);
            }
          });
    }
  }

  void ui(int id, String method, JSONObject a) {
    try {
      switch (method) {
        case "pick":
          waiting = id;
          boolean folder = a.optBoolean("folder");
          Intent pick =
              new Intent(folder ? Intent.ACTION_OPEN_DOCUMENT_TREE : Intent.ACTION_OPEN_DOCUMENT);
          if (!folder)
            pick.setType("*/*")
                .addCategory(Intent.CATEGORY_OPENABLE)
                .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
          startActivityForResult(pick, folder ? 102 : 101);
          return;
        case "pair":
          waiting = id;
          new IntentIntegrator(this)
              .setDesiredBarcodeFormats(IntentIntegrator.QR_CODE)
              .setBeepEnabled(false)
              .setPrompt("Scan the QR code on your laptop")
              .initiateScan();
          return;
        case "state":
          JSONObject s =
              Playback.live == null
                  ? new JSONObject(getSharedPreferences("playback", 0).getString("state", "{}"))
                  : Playback.live.state();
          s.put("live", Playback.live != null);
          result(id, s, null);
          return;
        case "control":
          if (Playback.live != null)
            Playback.live.action(a.getString("action"), a.optDouble("pos", 0));
          break;
        case "load":
          startForegroundService(new Intent(this, Playback.class).putExtra("load", a.toString()));
          break;
      }
      result(id, true, null);
    } catch (Exception e) {
      result(id, null, e);
    }
  }

  void entry(JSONArray list, Uri uri, String name, String path) throws Exception {
    String key = UUID.randomUUID().toString();
    staged.put(key, uri);
    list.put(new JSONObject().put("stage", key).put("name", name).put("path", path));
  }

  String name(Uri uri) {
    try (Cursor c =
        getContentResolver()
            .query(uri, new String[] {OpenableColumns.DISPLAY_NAME}, null, null, null)) {
      if (c != null && c.moveToFirst()) return c.getString(0);
    }
    return "Audio";
  }

  void tree(Uri tree, String parent, String path, JSONArray list) throws Exception {
    Uri children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, parent);
    try (Cursor rows =
        getContentResolver()
            .query(
                children,
                new String[] {
                  DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                  DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                  DocumentsContract.Document.COLUMN_MIME_TYPE
                },
                null,
                null,
                null)) {
      if (rows == null) throw new IOException("Folder could not be read");
      while (rows.moveToNext()) {
        String id = rows.getString(0), name = rows.getString(1), p = path + "/" + name;
        if (DocumentsContract.Document.MIME_TYPE_DIR.equals(rows.getString(2)))
          tree(tree, id, p, list);
        else entry(list, DocumentsContract.buildDocumentUriUsingTree(tree, id), name, p);
      }
    }
  }

  @Override
  protected void onActivityResult(int req, int code, Intent data) {
    super.onActivityResult(req, code, data);
    if (req == 103) {
      if (chooser != null)
        chooser.onReceiveValue(
            code == RESULT_OK && data != null && data.getData() != null
                ? new Uri[] {data.getData()}
                : null);
      chooser = null;
      return;
    }
    IntentResult scan = IntentIntegrator.parseActivityResult(req, code, data);
    if (scan != null) {
      final int id = waiting;
      waiting = 0;
      try {
        if (scan.getContents() != null) peer.save(scan.getContents());
        result(id, scan.getContents() != null, null);
      } catch (Exception e) {
        result(id, null, e);
      }
      return;
    }
    if (req != 101 && req != 102) return;
    final int id = waiting;
    waiting = 0;
    pool.execute(
        () -> {
          try {
            JSONArray list = new JSONArray();
            if (code == RESULT_OK && data != null) {
              staged.clear();
              if (req == 102) {
                Uri root = data.getData();
                if (root != null) {
                  String doc = DocumentsContract.getTreeDocumentId(root);
                  tree(
                      root,
                      doc,
                      name(DocumentsContract.buildDocumentUriUsingTree(root, doc)),
                      list);
                }
              } else if (data.getClipData() != null) {
                for (int i = 0; i < data.getClipData().getItemCount(); i++) {
                  Uri uri = data.getClipData().getItemAt(i).getUri();
                  if (uri != null) {
                    String n = name(uri);
                    entry(list, uri, n, n);
                  }
                }
              } else {
                Uri uri = data.getData();
                if (uri != null) {
                  String n = name(uri);
                  entry(list, uri, n, n);
                }
              }
            }
            result(id, list, null);
          } catch (Exception e) {
            result(id, null, e);
          }
        });
  }

  @Override
  public void onBackPressed() {
    web.evaluateJavascript(
        "window.goBack?.() || false",
        v -> {
          if (!"true".equals(v)) super.onBackPressed();
        });
  }

  @Override
  protected void onDestroy() {
    peer.stop();
    pool.shutdownNow();
    web.destroy();
    super.onDestroy();
  }
}
