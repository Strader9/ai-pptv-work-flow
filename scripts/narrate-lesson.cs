using System;
using System.IO;
using System.Linq;
using System.Speech.AudioFormat;
using System.Speech.Synthesis;
using System.Text;

internal static class NarrateLesson
{
    private static void Main(string[] args)
    {
        Console.InputEncoding = Encoding.UTF8;
        string rate = Console.ReadLine();
        using (var speech = new SpeechSynthesizer())
        {
            var voice = speech.GetInstalledVoices().FirstOrDefault(item =>
                item.Enabled && item.VoiceInfo.Culture.Name == "zh-CN");
            if (voice == null) throw new InvalidOperationException("Install a Windows Chinese speech voice.");
            speech.SelectVoice(voice.VoiceInfo.Name);
            speech.Rate = rate == "slow" ? -2 : -1;
            var format = new SpeechAudioFormatInfo(24000, AudioBitsPerSample.Sixteen, AudioChannel.Mono);
            int index = 0;
            string caption;
            while ((caption = Console.ReadLine()) != null)
            {
                speech.SetOutputToWaveFile(Path.Combine(args[0], "voice-" + index++ + ".wav"), format);
                speech.Speak(caption);
                speech.SetOutputToNull();
            }
        }
    }
}
