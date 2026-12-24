using System.Diagnostics;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace EXYURadio;

internal static class Program
{
    [STAThread]
    private static void Main(string[] args)
    {
        if (args.Contains("--test-audio")) {
            try { RadioAudio.SmokeTest(); }
            catch(Exception e) { File.WriteAllText("audio-error.txt",e.ToString()); Environment.ExitCode = 1; }
            return;
        }
        if (args.Length==2 && args[0]=="--test-update") {
            try { DesktopUpdate.Test(args[1]).GetAwaiter().GetResult(); }
            catch(Exception e) { File.WriteAllText("update-error.txt",e.ToString()); Environment.ExitCode=1; }
            return;
        }
        ApplicationConfiguration.Initialize();
        Application.Run(new RadioWindow());
    }
}

internal sealed class RadioWindow : Form
{
    private const string RadioUrl = "https://acealeksa1234-a11y.github.io/EX-YU-Radio-Web/";
    private readonly WebView2 browser = new() { Dock = DockStyle.Fill };

    private RadioAudio? audio;
    private static bool Trusted(string? source) =>
        Uri.TryCreate(source, UriKind.Absolute, out var u) &&
        new Uri(RadioUrl).IsBaseOf(u) && (u.AbsolutePath == "/EX-YU-Radio-Web/" ||
        u.AbsolutePath == "/EX-YU-Radio-Web/index.html");

    private void Report(long id, string ev)
    {
        if (!IsHandleCreated || IsDisposed) return;
        try {
            BeginInvoke(new Action(() => {
                if (IsDisposed || audio == null || !Trusted(browser.Source?.AbsoluteUri)) return;
                if (ev == "playing") audio.ApplyVolume(id);
                browser.CoreWebView2.PostWebMessageAsJson(System.Text.Json.JsonSerializer.Serialize(new {channel="radio-v1",id,ev}));
            }));
        } catch (InvalidOperationException) { }
    }

    private readonly CancellationTokenSource lifetime = new();
    private readonly Button upgrade = new() {
        Dock = DockStyle.Bottom, Height = 48, Visible = false,
        BackColor = Color.FromArgb(87,218,191), ForeColor = Color.Black,
        FlatStyle = FlatStyle.Flat, Cursor = Cursors.Hand
    };
    private readonly System.Windows.Forms.Timer checkTimer = new() { Interval = 3600000 };
    private DesktopUpdate? pending;
    private bool checking, installing;

    private async Task CheckDesktop(bool manual=false)
    {
        if (checking || installing || lifetime.IsCancellationRequested) return;
        checking=true;
        try {
            var next=await DesktopUpdate.Check(lifetime.Token);
            if(lifetime.IsCancellationRequested) return;
            pending=next;
            upgrade.Visible=next!=null;
            if(next!=null) upgrade.Text=$"Windows {next.Version} · Ažuriraj sada i ponovo pokreni radio ({next.Size/1000000} MB)";
        } catch(Exception) {
            if(manual && !lifetime.IsCancellationRequested)
                MessageBox.Show(this,"Windows ažuriranje trenutno nije dostupno. Pokušaj kasnije.","EX-YU Radio");
        } finally { checking=false; }
    }

    private async Task InstallDesktop()
    {
        if(installing || pending==null) return;
        installing=true;
        upgrade.Enabled=false;
        upgrade.Text="Preuzimanje…";
        try {
            await pending.Install(p=>upgrade.Text=p==100 ? "Provera instalacije…" : $"Preuzimanje · {p}%",lifetime.Token);
            Close();
        } catch(Exception) {
            if(!lifetime.IsCancellationRequested) {
                upgrade.Enabled=true;
                upgrade.Text="Ažuriranje nije uspelo · Pokušaj ponovo";
            }
        } finally { installing=false; }
    }

    public RadioWindow()
    {
        Text = "EX-YU Radio — Aleksandar Aleksovski";
        Width = 1300;
        Height = 850;
        MinimumSize = new System.Drawing.Size(740, 530);
        StartPosition = FormStartPosition.CenterScreen;
        Icon = new System.Drawing.Icon(Path.Combine(AppContext.BaseDirectory, "EX-YU-Radio.ico"));
        BackColor = System.Drawing.Color.FromArgb(6, 12, 27);
        Controls.Add(browser);
        Controls.Add(upgrade);
        upgrade.Click += async (_,_) => await InstallDesktop();
        checkTimer.Tick += async (_,_) => await CheckDesktop();
        Shown += async (_,_) => {
            DesktopUpdate.Cleanup();
            checkTimer.Start();
            await CheckDesktop();
        };
        FormClosing += (_,_) => { lifetime.Cancel(); checkTimer.Dispose(); audio?.Dispose(); audio = null; };
        Shown += async (_, _) => await InitializeRadioAsync();
    }

    private async Task InitializeRadioAsync()
    {
        try
        {
            var profileDirectory = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "EX-YU-Radio", "WebView2");
            Directory.CreateDirectory(profileDirectory);
            var environment = await CoreWebView2Environment.CreateAsync(null, profileDirectory);
            await browser.EnsureCoreWebView2Async(environment);
            browser.CoreWebView2.Settings.AreDevToolsEnabled = false;
            browser.CoreWebView2.Settings.IsStatusBarEnabled = false;
            browser.CoreWebView2.NewWindowRequested += (_, request) =>
            {
                request.Handled = true;
                try
                {
                    if (Uri.TryCreate(request.Uri, UriKind.Absolute, out var uri) &&
                        (uri.Scheme == Uri.UriSchemeHttps || uri.Scheme == Uri.UriSchemeHttp))
                    {
                        Process.Start(new ProcessStartInfo(uri.AbsoluteUri) { UseShellExecute = true });
                    }
                }
                catch { /* A blocked external URL must not crash the radio. */ }
            };
            var web = browser.CoreWebView2;
            try {
                audio = new RadioAudio(Report);
                web.NavigationStarting += (_,_) => audio?.Stop();
                web.WebMessageReceived += (_,msg) => {
                    if (!Trusted(msg.Source) || !Trusted(web.Source)) return;
                    try { audio?.Handle(msg.WebMessageAsJson); }
                    catch (Exception) { Report(0,"failed"); }
                };
                await web.AddScriptToExecuteOnDocumentCreatedAsync("if(window===top) window.exyuVlcVersion=1;");
                Text = "EX-YU Radio 10.3 — VLC";
            } catch (Exception) { Text = "EX-YU Radio 10.3 — Web audio"; }
            await web.AddScriptToExecuteOnDocumentCreatedAsync("if(window===top) window.exyuDesktopUpdates=1;");
            web.WebMessageReceived += async (_,msg) => {
                if(Trusted(msg.Source) && Trusted(web.Source) && msg.WebMessageAsJson == "\"check-desktop\"")
                    await CheckDesktop(true);
            };
            web.Navigate(RadioUrl);
        }
        catch (Exception error)
        {
            MessageBox.Show(
                "Ne mogu da pokrenem EX-YU Radio. Proveri internet vezu i Microsoft Edge WebView2 Runtime.\n\n"
                    + error.Message,
                "EX-YU Radio", MessageBoxButtons.OK, MessageBoxIcon.Warning);
        }
    }
}
