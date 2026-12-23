# Changelog

## 1.2.5

First public version. Windows only.

- Answers messages that start with `!` in your Moodle chat with yourself, using the AI service you choose.
- Commands for files, images, models, status and pausing.
- English and Romanian, light and dark.
- Optional hosting on your own Cloudflare account (beta), so the bot answers while your computer is off. The app asks before it stores your login there.
- "Log out and delete all data" also clears cached Moodle pages, and nothing that was still under way can bring data back.
- Moodle sites and AI services without https are refused, except on your own computer. AI services on a local network are allowed too.
- A key that an AI service repeats in an error message is removed before the message is shown.
