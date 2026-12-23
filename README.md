# MoodleBot

*[Română](README.ro.md)*

Ask an AI from your Moodle chat. Write a message to yourself that starts with `!`, and the answer appears in the same chat, on your computer and on your phone.

**[Download for Windows](../../releases/latest/download/MoodleBot-Windows.exe)** · free · nothing to install

![The home screen of MoodleBot, with two answered questions](docs/images/home-en.png)

> **Please read this first**
> - MoodleBot is unofficial. It is not affiliated with or approved by Moodle or any university.
> - Follow the rules of your school or university about AI and about automated tools.
> - **Do not use it during quizzes, tests or exams.**
> - AI answers can be wrong. Check anything that matters.

## Set it up

You need Windows 10 or 11, a Moodle account and about five minutes.

1. **Download the app** with the link above and open it. It takes about 10 seconds to appear. If Windows shows a blue warning, see [below](#windows-protected-your-pc).
2. **Log in to Moodle.** Open Moodle in your browser, copy its address into the app, click **Log in to Moodle** and use the normal login page of your university. The app never sees your password.
3. **Choose an AI** and click **Get a key**. See [how to get a free one](#get-a-free-ai-key).
4. **Paste the key** and click **Test and save**.
5. **Click "Send a test question".** When you see "It works", you are done.

If Moodle says you have no chat with yourself yet, open Messages in Moodle, search for your own name and send yourself any message once.

### Windows protected your PC

Windows shows this for apps that are not signed with a paid certificate, and this one is not. The warning means that Windows doesn't know the app. It says nothing about whether the app is safe.

If you downloaded it from this page, click **More info**, then **Run anyway**. If you got the file from anywhere else, delete it and download it here.

To be sure that the file is the original, open PowerShell in your Downloads folder, run the line below and compare the result with `SHA256SUMS.txt` on the [release page](../../releases/latest):

```powershell
Get-FileHash MoodleBot-Windows.exe
```

### Get a free AI key

A key is a long code that lets the app use an AI in your name. Google Gemini is a good start, because it can also read images and PDFs:

1. Open [Google AI Studio](https://aistudio.google.com/apikey) and log in with a Google account.
2. Create an API key and copy it.
3. Paste it in MoodleBot and click **Test and save**.

Groq has a free tier too, and OpenRouter has some free models. OpenAI and Anthropic cost money. Ollama is free and runs on your own computer.

![The list of AI services in the settings](docs/images/ai-en.png)

Never share your key. Anyone who has it can use up your limit or your money.

## What you can write

| Message | What happens |
|---|---|
| `!why is the sky blue` | Answers the question |
| `!file a summary of chapter 3` | Writes the answer to a file and posts the link |
| `!img a cat in a lab coat` | Makes a picture, if your AI service can |
| `!new` | Forgets the previous questions |
| `!model` | Lists the models, or switches to the one you name |
| `!status` | Shows the model and how long the bot has been running |
| `!stop` | Pauses the bot |
| `!help` | Shows this list |

If your message has a link to a file from the same Moodle, the bot reads the file and sends it to the AI.

## Keep it running with the computer off (beta)

Normally the bot answers while your computer is on and the app is open. If you want answers at any time, it can run on your own free Cloudflare account instead. This is optional and off by default.

**Before you choose this:** your Moodle login, your AI key and your latest questions and answers are then stored in your Cloudflare account. Anyone who gets into that account could use them. The app asks you to agree first.

1. In MoodleBot, open Settings → **Hosting** and choose **Cloudflare**.
2. Click **Open Cloudflare** and log in, or make a free account.
3. Click **Continue to summary**, then **Create token**, and copy the code.
4. Paste it in the app, click **Move the bot to Cloudflare** and agree. The first time can take up to three minutes.

![The hosting settings](docs/images/hosting-en.png)

From then on, you change everything from the app. To go back, choose **This PC** in the same place. That deletes the bot from Cloudflare with everything it stored.

This is a beta: it can stop working if Cloudflare changes something. An AI that runs on your computer, such as Ollama, cannot be used this way.

## Your privacy

- The bot reads and writes only your chat with yourself.
- Your questions go to Moodle and to the AI service you chose. There is no tracking, and the app has no server of its own.
- The Moodle login, AI keys and Cloudflare code are encrypted on your computer. The history is kept there too, not encrypted, and you can turn it off.
- On its free tier, Google uses what you send to improve its products. Don't send anything private.
- Files go to a "MoodleBot" folder in your private files on Moodle. If Moodle refuses one, it is saved in Documents. A public file site is used only if you turn that on.
- The app asks GitHub once a day whether there is a new version. You can turn this off.

More details are in [SECURITY.md](SECURITY.md).

## If something doesn't work

| Problem | Try this |
|---|---|
| The bot doesn't answer | Check that the app says "Listening to your chat" and that the message starts with `!`. It must be in the chat with yourself. |
| "Your Moodle login has expired" | Click **Log in to Moodle** again. |
| "The AI limit was reached" | Wait a little, or choose another model or service in Settings → AI. |
| "The AI service is overloaded" | Try again in a few minutes, or choose another model. |
| Files cannot be sent or read | Your Moodle site has turned off mobile access. Questions still work. |
| `!img` doesn't work | Many services, and many free tiers, cannot make pictures. |
| Cloudflare refuses the code | Create a new one with the link in the app and copy all of it. |
| The window is gone | The app is still running. Click its icon next to the clock. |

Still stuck? [Report a bug](../../issues/new/choose). The page is public, so **never post keys, codes or logins** there.

## Remove it

1. In the app, open Settings → Privacy and click **Log out and delete all data**. This also deletes the hosted bot.
2. Right-click the icon next to the clock and choose **Quit**.
3. Delete `MoodleBot-Windows.exe`, and the folder `%APPDATA%\moodlebot` if you want no trace of the app.
4. To cancel the codes themselves, follow the short list in [SECURITY.md](SECURITY.md#if-a-login-or-key-may-have-leaked).

Your messages and files on Moodle stay, and so do files in Documents.

## Linux and macOS

Not available yet.

## For developers

You need Node 26.

```sh
npm ci
node node_modules/electron/install.js
npm start            # build and open the app
npm test             # tests against a fake Moodle, AI and Cloudflare
npm run test:app     # drives the real app and saves a picture of every screen
npm run package      # builds the app in release/
```

To prepare a release, change the version in `package.json` and `package-lock.json`, update `CHANGELOG.md` and push a tag such as `v1.2.5`. GitHub runs the tests, builds the app and creates a draft release, which stays hidden until someone publishes it.

[MIT licence](LICENSE)
