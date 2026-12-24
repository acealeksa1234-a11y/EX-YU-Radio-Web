using System.Diagnostics;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text.Json;

namespace EXYURadio;

internal sealed record DesktopUpdate(string Version, long Size, string Sha256)
{
    // Only this repository can select an installer. No web message supplies a URL or arguments.
    private const string Release = "https://github.com/acealeksa1234-a11y/EX-YU-Radio-Web/releases/download/installers-v1/";
    private static readonly HttpClient Client = new() {
        Timeout = TimeSpan.FromSeconds(25), MaxResponseContentBufferSize = 8192
    };
    public static readonly System.Version Installed = typeof(DesktopUpdate).Assembly.GetName().Version!;
    private static readonly string Folder = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"EX-YU-Radio","Updates");

    public static async Task<DesktopUpdate?> Check(CancellationToken token)
    {
        var url = Release+"windows-update.json?t="+DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        var data = await Client.GetStringAsync(url,token);
        var update = JsonSerializer.Deserialize<DesktopUpdate>(data) ?? throw new InvalidDataException();
        return update.IsNewer(Installed) ? update : null;
    }

    private bool IsNewer(System.Version installed)
    {
        if (!System.Version.TryParse(Version,out var v) || v.Build < 0 || v.Revision != -1 ||
            Size is < 1000000 or > 400000000 || Sha256?.Length != 64 || !Sha256.All(Uri.IsHexDigit))
            throw new InvalidDataException("Neispravan opis ažuriranja.");
        return v > installed;
    }

    private async Task Verify(Stream file, CancellationToken token)
    {
        if(file.Length != Size) throw new InvalidDataException("Veličina instalacije ne odgovara.");
        file.Position = 0;
        var hash = await SHA256.HashDataAsync(file,token);
        if (!Convert.ToHexString(hash).Equals(Sha256,StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException("Provera instalacije nije uspela.");
    }

    public async Task Install(Action<int> progress,CancellationToken cancel)
    {
        if(!IsNewer(Installed)) throw new InvalidOperationException();
        using var limit = CancellationTokenSource.CreateLinkedTokenSource(cancel);
        limit.CancelAfter(TimeSpan.FromMinutes(20));
        var token = limit.Token;
        Directory.CreateDirectory(Folder);
        var path = Path.Combine(Folder,"Setup-"+Guid.NewGuid().ToString("N")+".exe");
        try {
            using var response = await Client.GetAsync(Release+"EX-YU-Radio-Setup.exe",
                HttpCompletionOption.ResponseHeadersRead,token);
            response.EnsureSuccessStatusCode();
            await using var source = await response.Content.ReadAsStreamAsync(token);
            await using(var file = new FileStream(path,FileMode.CreateNew,FileAccess.Write,FileShare.None,81920,true)) {
                var buffer = new byte[81920];
                int n, last=-1;
                while((n=await source.ReadAsync(buffer,token))>0) {
                    if(file.Length+n>Size) throw new InvalidDataException();
                    await file.WriteAsync(buffer.AsMemory(0,n),token);
                    var percent=(int)(file.Position*100/Size);
                    if(percent!=last) progress(last=percent);
                }
            }
            using var locked = File.Open(path,FileMode.Open,FileAccess.Read,FileShare.Read);
            await Verify(locked,token);
            var info=FileVersionInfo.GetVersionInfo(path);
            if ($"{info.FileMajorPart}.{info.FileMinorPart}.{info.FileBuildPart}" != Version)
                throw new InvalidDataException("Verzija se ne poklapa.");
            token.ThrowIfCancellationRequested();
            using var setup=Process.Start(new ProcessStartInfo(path,
                "/SILENT /SUPPRESSMSGBOXES /NORESTART /RADIOUPDATE=1") {
                    WorkingDirectory=Folder,UseShellExecute=true
                }) ?? throw new InvalidOperationException();
        } catch { try { File.Delete(path); } catch {} throw; }
    }

    public static void Cleanup()
    {
        try {
            foreach(var path in Directory.EnumerateFiles(Folder,"Setup-*.exe"))
                if(Guid.TryParseExact(Path.GetFileNameWithoutExtension(path)[6..],"N",out _))
                    try { File.Delete(path); } catch(IOException) {}
        } catch(IOException) {} catch(UnauthorizedAccessException) {}
    }

    public static async Task Test(string path)
    {
        var bytes=await File.ReadAllBytesAsync(path);
        var item=new DesktopUpdate(Installed.ToString(3),bytes.LongLength,Convert.ToHexString(SHA256.HashData(bytes)));
        if(item.IsNewer(Installed)||!item.IsNewer(new System.Version(10,2,0))) throw new Exception("Version test");
        var info=FileVersionInfo.GetVersionInfo(path);
        if($"{info.FileMajorPart}.{info.FileMinorPart}.{info.FileBuildPart}" != item.Version) throw new Exception("Setup version");
        using var input=new MemoryStream(bytes);
        await item.Verify(input,default);
        bytes[0]^=1;
        try { await item.Verify(input,default); } catch(InvalidDataException) { return; }
        throw new Exception("Corrupt setup was accepted");
    }
}
