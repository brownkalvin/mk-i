package local.mki;

import android.app.*;
import android.content.*;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.media.*;
import android.media.session.*;
import android.os.*;
import java.io.File;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.*;

public class Playback extends Service {
  static Playback live;
  private MediaPlayer player;
  private MediaSession media;
  private JSONArray queue = new JSONArray();
  private int index;
  private boolean prepared, wantPlay;
  private long startAt;
  private Bitmap art;
  private String artId = "";
  private final ExecutorService artLoader = Executors.newSingleThreadExecutor();
  private final Handler handler = new Handler(Looper.getMainLooper());
  private final Runnable checkpoint =
      new Runnable() {
        public void run() {
          persist();
          handler.postDelayed(this, 1000);
        }
      };
  private final BroadcastReceiver noisy =
      new BroadcastReceiver() {
        public void onReceive(Context c, Intent i) {
          action("pause", 0);
        }
      };

  @Override
  public void onCreate() {
    super.onCreate();
    live = this;
    getSystemService(NotificationManager.class)
        .createNotificationChannel(
            new NotificationChannel("music", "Music playback", NotificationManager.IMPORTANCE_LOW));
    media = new MediaSession(this, "mk-i");
    media.setCallback(
        new MediaSession.Callback() {
          public void onPlay() {
            action("resume", 0);
          }

          public void onPause() {
            action("pause", 0);
          }

          public void onSkipToNext() {
            action("next", 0);
          }

          public void onSkipToPrevious() {
            action("prev", 0);
          }

          public void onSeekTo(long p) {
            action("seek", p / 1000.0);
          }

          public void onStop() {
            action("stop", 0);
          }
        });
    media.setActive(true);
    IntentFilter noisyFilter = new IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY);
    if (Build.VERSION.SDK_INT >= 33) {
      registerReceiver(noisy, noisyFilter, Context.RECEIVER_NOT_EXPORTED);
    } else {
      registerReceiver(noisy, noisyFilter);
    }
    handler.post(checkpoint);
  }

  JSONObject item() {
    JSONObject t = queue.optJSONObject(index);
    return t == null ? new JSONObject() : t;
  }

  JSONObject state() {
    JSONObject s = new JSONObject();
    try {
      JSONArray ids = new JSONArray();
      for (int i = 0; i < queue.length(); i++) ids.put(queue.getJSONObject(i).getString("id"));
      s.put("id", item().optString("id"))
          .put("queue", ids)
          .put("pos", (prepared ? player.getCurrentPosition() : startAt) / 1000.0)
          .put("playing", prepared ? player.isPlaying() : wantPlay);
    } catch (Exception ignored) {
    }
    return s;
  }

  void persist() {
    if (queue.length() > 0)
      getSharedPreferences("playback", 0).edit().putString("state", state().toString()).apply();
  }

  Notification notification() {
    Intent open = new Intent(this, MainActivity.class);
    open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
    Notification.Builder b =
        new Notification.Builder(this, "music")
            .setSmallIcon(android.R.drawable.ic_media_play)
            .setContentTitle(item().optString("title", "mk-i"))
            .setContentText(item().optString("artist"))
            .setLargeIcon(art)
            .setContentIntent(
                PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE))
            .setStyle(
                new Notification.MediaStyle()
                    .setMediaSession(media.getSessionToken())
                    .setShowActionsInCompactView(0, 1, 2));
    String[] actions = {"prev", wantPlay ? "pause" : "resume", "next"};
    int[] icons = {
      android.R.drawable.ic_media_previous,
      wantPlay ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play,
      android.R.drawable.ic_media_next
    };
    for (int i = 0; i < 3; i++)
      b.addAction(
          icons[i],
          actions[i],
          PendingIntent.getService(
              this,
              i,
              new Intent(this, Playback.class).setAction(actions[i]),
              PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT));
    return b.build();
  }

  void update() {
    long pos = prepared ? player.getCurrentPosition() : startAt;
    boolean playing = prepared && player.isPlaying();
    media.setPlaybackState(
        new PlaybackState.Builder()
            .setActions(
                PlaybackState.ACTION_PLAY_PAUSE
                    | PlaybackState.ACTION_PLAY
                    | PlaybackState.ACTION_PAUSE
                    | PlaybackState.ACTION_SKIP_TO_NEXT
                    | PlaybackState.ACTION_SKIP_TO_PREVIOUS
                    | PlaybackState.ACTION_SEEK_TO)
            .setState(
                playing ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED,
                pos,
                playing ? 1 : 0)
            .build());
    getSystemService(NotificationManager.class).notify(1, notification());
    persist();
  }

  int focus() {
    return getSystemService(AudioManager.class)
        .requestAudioFocus(focusListener, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN);
  }

  final AudioManager.OnAudioFocusChangeListener focusListener =
      change -> {
        if (change == AudioManager.AUDIOFOCUS_LOSS
            || change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) action("pause", 0);
      };

  void applyMetadata(JSONObject t) {
    MediaMetadata.Builder mb =
        new MediaMetadata.Builder()
            .putString(MediaMetadata.METADATA_KEY_TITLE, t.optString("title"))
            .putString(MediaMetadata.METADATA_KEY_ARTIST, t.optString("artist"))
            .putString(MediaMetadata.METADATA_KEY_ALBUM, t.optString("album"))
            .putLong(
                MediaMetadata.METADATA_KEY_DURATION, (long) (t.optDouble("duration", 0) * 1000));
    if (art != null) mb.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, art);
    media.setMetadata(mb.build());
  }

  void load(boolean play, long position) {
    if (player != null) {
      player.release();
      player = null;
    }
    prepared = false;
    wantPlay = play;
    startAt = position;
    JSONObject t = item();
    String id = t.optString("id");
    if (!id.matches("[a-f0-9]{64}")) return;
    try {
      player = new MediaPlayer();
      player.setWakeMode(this, PowerManager.PARTIAL_WAKE_LOCK);
      player.setAudioAttributes(
          new AudioAttributes.Builder()
              .setUsage(AudioAttributes.USAGE_MEDIA)
              .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
              .build());
      player.setDataSource(new File(new File(getFilesDir(), "objects"), id).getPath());
      String cover = t.optString("cover");
      if (!cover.equals(artId)) {
        artId = cover;
        if (!cover.matches("[a-f0-9]{64}")) art = null;
        else {
          final String targetCover = cover;
          final File artFile = new File(new File(getFilesDir(), "objects"), cover);
          artLoader.execute(
              () -> {
                Bitmap decoded = artFile.exists() ? BitmapFactory.decodeFile(artFile.getPath()) : null;
                handler.post(
                    () -> {
                      if (!targetCover.equals(artId)) return;
                      art = decoded;
                      applyMetadata(item());
                      update();
                    });
              });
        }
      }
      applyMetadata(t);
      player.setOnPreparedListener(
          p -> {
            prepared = true;
            p.seekTo(startAt, MediaPlayer.SEEK_CLOSEST);
            if (wantPlay && focus() == AudioManager.AUDIOFOCUS_REQUEST_GRANTED) p.start();
            update();
          });
      player.setOnCompletionListener(
          p -> {
            if (index + 1 < queue.length()) {
              index++;
              load(true, 0);
            } else {
              wantPlay = false;
              startAt = 0;
              p.seekTo(0);
              update();
            }
          });
      player.setOnErrorListener(
          (p, a, b) -> {
            wantPlay = false;
            prepared = false;
            update();
            return true;
          });
      player.prepareAsync();
      update();
    } catch (Exception e) {
      wantPlay = false;
      prepared = false;
      update();
    }
  }

  void action(String action, double pos) {
    if (action.equals("stop")) {
      queue = new JSONArray();
      getSharedPreferences("playback", 0).edit().clear().apply();
      stopSelf();
      return;
    }
    if (queue.length() == 0) return;
    switch (action) {
      case "pause":
        wantPlay = false;
        if (prepared && player.isPlaying()) player.pause();
        break;
      case "resume":
        wantPlay = true;
        if (prepared && focus() == AudioManager.AUDIOFOCUS_REQUEST_GRANTED) player.start();
        break;
      case "seek":
        startAt = (long) (pos * 1000);
        if (prepared) player.seekTo(startAt, MediaPlayer.SEEK_CLOSEST);
        break;
      case "next":
        if (index + 1 < queue.length()) {
          index++;
          load(true, 0);
        }
        return;
      case "prev":
        if (prepared && player.getCurrentPosition() > 3000) {
          startAt = 0;
          player.seekTo(0);
        } else {
          index = Math.max(0, index - 1);
          load(true, 0);
          return;
        }
        break;
    }
    update();
  }

  @Override
  public int onStartCommand(Intent i, int flags, int start) {
    if (i == null) return START_NOT_STICKY;
    if (Build.VERSION.SDK_INT >= 29) {
      startForeground(1, notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
    } else {
      startForeground(1, notification());
    }
    try {
      if (i.hasExtra("load")) {
        JSONObject a = new JSONObject(i.getStringExtra("load"));
        queue = a.getJSONArray("queue");
        index = 0;
        for (int j = 0; j < queue.length(); j++)
          if (queue.getJSONObject(j).getString("id").equals(a.getString("id"))) index = j;
        load(a.optBoolean("play"), (long) (a.optDouble("pos", 0) * 1000));
      } else if (i.getAction() != null) action(i.getAction(), i.getDoubleExtra("pos", 0));
    } catch (Exception e) {
      stopSelf();
    }
    return START_NOT_STICKY;
  }

  @Override
  public void onDestroy() {
    persist();
    live = null;
    handler.removeCallbacks(checkpoint);
    artLoader.shutdownNow();
    unregisterReceiver(noisy);
    if (player != null) player.release();
    media.release();
    getSystemService(AudioManager.class).abandonAudioFocus(focusListener);
    stopForeground(true);
    super.onDestroy();
  }

  @Override
  public IBinder onBind(Intent i) {
    return null;
  }
}
