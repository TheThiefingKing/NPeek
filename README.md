# NPeek v1.5.0w

NPeek is a Chrome extension that helps NTSC students review their test performance, explore questions, compare attempts and track progress over time.

> **Important:** An access key is required to activate NPeek.

## Features

- **Test catalogue:** Browse available NTSC tests and select attempts to analyse.
- **Overview:** Review marks, percentages, ranks and other attempt summaries.
- **Question explorer:** Inspect questions, answers, outcomes and subject groupings.
- **Performance graphs (Pro):** Explore historical performance and subject-level trends.
- **Test comparison (Pro):** Compare two attempts.
- **Downloads (Pro):** Export supported catalogue, attempt and question data.

## Requirements

- Google Chrome on desktop (Windows, macOS or Linux).
- An active account on the official NTSC portal: <https://ntsc.narayanatalent.com/>.
- A valid NPeek access key supplied by the NPeek administrator.
- An internet connection while using NPeek.

## Install NPeek from this GitHub repository

NPeek is distributed here as source files because it is not being installed from the Chrome Web Store. You will need to load the extension once through Chrome's (or a Chromium-based browser's) Developer mode.

1. Open this GitHub repository.
2. Click **Releases** and then download the latest **.ZIP**.
3. Extract the downloaded ZIP completely. Do not try to load the ZIP file itself.
4. Open Chrome (or any Chromium-based browser) and go to **`chrome://extensions`** (or **[YourBrowserName]://extensions**).
5. Turn on **Developer mode** using the switch near the top-right corner.
6. Click **Load unpacked**.
7. Select the extracted NPeek **folder**. The folder should contain files such as `manifest.json`, `app.html`, `app.js`, and `background.js`.
8. NPeek should now appear in your Chrome extensions list.

### Pin NPeek to the toolbar

You might have to pin NPeek to your toolbar if it does not automaticaly appear.
1. Click Chrome's **Extensions** puzzle-piece icon.
2. Find **NPeek** in the list.
3. Click the pin icon beside it.

You can now open NPeek from the Chrome toolbar.

### Update NPeek

When a new version of NPeek is released, you can update as follows.

1. Open this GitHub repository.
2. Click **Releases** and then download the latest **.ZIP**.
2. Extract the downloaded ZIP completely. Do not try to load the ZIP file itself.
3. Open Chrome (or any Chromium-based browser) and go to **`chrome://extensions`** (or **[YourBrowserName]://extensions**).
4. Make sure **Developer mode** is switched on.
5. Remove the existing (old) version of NPeek.
6. Click **Load unpacked**.
7. Select the extracted NPeek **folder**. The folder should contain files such as `manifest.json`, `app.html`, `app.js`, and `background.js`.
8. The new version of NPeek should now appear in your Chrome extensions list. (Pin to toolbar if necessary)


## Keys

A key that has already been bound to another NTSC identity cannot normally be used with a different account. Contact the NPeek administrator if the key was accidentally activated against the wrong account.

NPeek saves the activated key in Chrome's local extension storage for that Chrome profile, so it normally does not need to be entered every time. The key is still checked against the licensing service periodically and when you use the refresh control.

## Using NPeek

- Keep the official NTSC portal open and signed in while using NPeek.
- Use the **Refresh** control at the top-left of NPeek to refresh access and reload the test catalogue and previously analysed attempts.
- Open **Settings** for NPeek preferences and the logout option.
- Your available features depend on the tier attached to your key. Pro-only features are indicated in the interface for Regular accounts.

## Updating NPeek

When a new release is published:

1. Download the latest repository ZIP using **Code → Download ZIP**.
2. Extract it.
3. Copy the new extension files over the existing extracted NPeek folder, keeping the folder at the same location.
4. Open **`chrome://extensions`** and click **Reload** on the NPeek card.

Keeping the same folder location and reloading the extension helps retain the existing extension identity and locally saved activation. Avoid removing the extension unless necessary; uninstalling an extension can remove its locally stored data, including the saved key.

Check the repository's release notes or `CHANGELOG.md` for changes included in each version.

## Troubleshooting

### NPeek says the NTSC portal is not open

Open <https://ntsc.narayanatalent.com/> in a normal Chrome tab, sign in, keep that tab open, and then click NPeek again.

### NPeek says the NTSC login session is missing

Your NTSC session may have expired. Sign in to the official portal again, then click **Refresh** in NPeek or reopen NPeek.

### My access key is rejected

Check that you entered the complete key correctly and that it has not expired or been revoked. Also confirm that you are signed in to the NTSC account to which the key was first bound. Contact the NPeek administrator if the issue continues.

### Pro features are unavailable

Your key may be assigned to the Regular tier. Contact the NPeek administrator to confirm or change the tier.

### The extension does not appear after loading

Make sure you selected the folder containing `manifest.json` directly, not the outer download folder or the ZIP file. Check `chrome://extensions` for an error shown on the NPeek card.

## Permissions and data use

NPeek requests Chrome permissions needed to open its dashboard, locate the signed-in NTSC tab, access the NTSC session in that tab, store the activation state locally and communicate with the NPeek licensing service.

- **NTSC portal access:** NPeek uses the active NTSC browser session to request the test catalogue and analysis data shown in the application.
- **Licence verification:** During activation and subsequent licence checks, NPeek sends the access key and the NTSC account identity fields used for key binding to the configured NPeek licensing service. The NTSC bearer token is used for NTSC API requests and is not included in the licence-validation request.
- **Local storage:** The access key and activation state are saved in the local Chrome extension storage for convenience.

Only use NPeek with an NTSC account you are authorised to access. Do not share your NPeek access key. Review the privacy information provided by the NPeek administrator before activation.

## Support

For access keys, tier changes, account-binding resets or other support, contact the NPeek administrator through the channel from which you received your key.

## Disclaimer

NPeek is an independent third-party tool and is not affiliated with, endorsed by or operated by NTSC or NarayanaTalent. NTSC is the source of the portal data displayed by NPeek. Use the official NTSC portal as the authoritative source for your academic records.
