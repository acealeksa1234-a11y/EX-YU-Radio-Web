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
        FormClosing += (_,_) => { audio?.Dispose(); audio = null; };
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
                Text = "EX-YU Radio 10.2 — VLC";
            } catch (Exception) { Text = "EX-YU Radio 10.2 — Web audio"; }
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
