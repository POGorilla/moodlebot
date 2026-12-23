# Security

## Report a problem

Please don't open a public issue for a security problem. On this repository's page, open the **Security** tab and choose **Report a vulnerability**. Only the maintainers can read it.

Never include your Moodle login, AI key or Cloudflare code, not even in a private report. Only the latest version gets fixes.

## If a login or key may have leaked

- **Moodle:** open Preferences → Security keys (`/user/managetoken.php` on your Moodle site) and press **Reset** next to the mobile service. Some sites don't show this page. There, ask your Moodle support to cancel the key.
- **AI key:** delete it on the website of the AI service.
- **Cloudflare code:** open [API tokens](https://dash.cloudflare.com/profile/api-tokens) and delete **MoodleBot**. If you hosted the bot, also delete the Worker named `moodlebot`.

## Where secrets are kept

- **On your computer:** the Moodle login, AI keys and Cloudflare code are encrypted with the protection built into Windows for your user account. A program that runs under your account could still ask Windows to decrypt them. Settings and history are not encrypted.
- **On Cloudflare, only if you turn on hosting:** the Moodle login and AI key are stored as Worker secrets in your own account, together with the latest questions and answers.
- The app has no server of its own and collects nothing.
