using LibVLCSharp.Shared;
using System.Text.Json;

namespace EXYURadio;

// Commands run on the UI thread. Never stop or dispose a player inside a VLC callback.
internal sealed class RadioAudio : IDisposable
{
    private readonly LibVLC engine;
    private readonly Action<long,string> notify;
    private MediaPlayer? player;
    private long active;
    private int volume = 65;

    public RadioAudio(Action<long,string> notify, bool test = false)
    {
        this.notify = notify;
        Core.Initialize(Path.Combine(AppContext.BaseDirectory, "libvlc", "win-x64"));
        engine = new LibVLC("--no-video", "--no-spu", "--no-interact", "--network-caching=1500",
            test ? "--aout=dummy" : "--no-osd");
    }

    public void Handle(string json)
    {
        using var doc = JsonDocument.Parse(json);
        var msg = doc.RootElement;
        if (msg.GetProperty("channel").GetString() != "radio-v1") return;
        var id = msg.GetProperty("id").GetInt64();
        switch (msg.GetProperty("cmd").GetString())
        {
            case "stop": Stop(); break;
            case "volume":
                volume = Math.Clamp(msg.GetProperty("volume").GetInt32(),0,100);
                if (player != null) player.Volume = volume;
                break;
            case "play":
                Stop();
                if (!Uri.TryCreate(msg.GetProperty("url").GetString(),UriKind.Absolute,out var url)
                    || (url.Scheme != "https" && url.Scheme != "http") || url.UserInfo.Length != 0)
                { notify(id,"error"); return; }
                volume = Math.Clamp(msg.GetProperty("volume").GetInt32(),0,100);
                Start(id,url);
                break;
        }
    }

    private void Start(long id, Uri url)
    {
        active = id;
        var next = new MediaPlayer(engine);
        player = next;
        next.Playing += (_,_) => notify(id,"playing");
        next.EncounteredError += (_,_) => notify(id,"error");
        next.EndReached += (_,_) => notify(id,"ended");
        using var media = new Media(engine,url);
        next.Volume = volume;
        if (!next.Play(media)) notify(id,"error");
    }

    public void ApplyVolume(long id)
    {
        if (active == id && player != null) player.Volume = volume;
    }

    public void Stop()
    {
        var old = player;
        player = null;
        if (old == null) return;
        old.Stop();
        old.Dispose();
    }

    public void Dispose() { Stop(); engine.Dispose(); }

    public static void SmokeTest()
    {
        var path = Path.Combine(Path.GetTempPath(),Guid.NewGuid()+".wav");
        try {
            using (var w = new BinaryWriter(File.Create(path))) {
                w.Write("RIFF"u8); w.Write(32036); w.Write("WAVEfmt "u8); w.Write(16);
                w.Write((short)1); w.Write((short)1); w.Write(8000); w.Write(16000);
                w.Write((short)2); w.Write((short)16); w.Write("data"u8); w.Write(32000); w.Write(new byte[32000]);
            }
            using var signal = new ManualResetEventSlim();
            using var audio = new RadioAudio((_,ev)=>{ if(ev=="playing") signal.Set(); },true);
            audio.Start(1,new Uri(path));
            if(!signal.Wait(12000)) throw new Exception("VLC did not start");
        } finally { File.Delete(path); }
    }
}
