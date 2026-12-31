# IP Address — LAN Message & File Transfer

A small Node.js web app for sending text messages and files between devices on a local network. Open the app in a browser, select a receiving device, and send; the receiver sees new items in the **Received** section.

## Requirements

- Node.js 18 or newer
- Devices on the same Wi-Fi or local network
- The server's port (default `3000`) allowed through the host computer's firewall

## Run locally

```bash
npm install
npm start
```

Open `http://localhost:3000` on the computer running the server. On another device on the same network, open `http://<server-LAN-IP>:3000`. The app shows the server's LAN address and can display a QR code to open it on another device.

Keep the server running while transferring. Set `PORT` to use a different port; otherwise the app uses `3000`.

## Phone and web demo with 20 devices

Start the server as usual, then open `http://<server-LAN-IP>:3000/?demo=1` on a phone or desktop browser. The layout adapts to the screen and shows 20 simulated phones. Select one or more phones to try the message and file-send flows. Sends are simulated, the Received section shows sample items, and deletes affect only temporary in-browser demo data. Nothing is sent to other devices or uploaded to the server. The normal app is unchanged when opened without `?demo=1`.

## Typical workflow

1. Start the server and open the app on the devices that will send or receive.
2. Give each device an optional name so it is easier to identify.
3. On the sender, select one or more receiving devices.
4. Use **Send** to compose a message or choose a file, then send it.
5. The receiver finds messages and files in **Received**. Files can be previewed when supported or downloaded. Use the trash button to delete an item.

The live device list includes devices that currently have the app open. A receiver needs to keep the page open for in-page notifications. Browsers require a user gesture before playing audio, so tap **Enable sound** once on the receiving page. Incoming messages and files can then play a notification sound without selecting a device.

The server allows up to 20 non-server devices to be connected at the same time. The server computer does not count toward this limit. A new device is told to wait until one of the connected devices disconnects.

Files up to 20 MB are accepted. Images, PDFs, video, audio, and text files can be previewed; other file types are offered as downloads.

## How it works

```text
Sender browser
    │  POST /api/message or /api/file
    ▼
Node.js server ── validates the recipient and stores the item
    │
    ├── Messages: data/inbox.json
    └── Files:    uploads/ (server device) or uploads/<recipient-IP>/
    │
    └── Server-Sent Event (/api/events) tells the receiver to refresh
             ▼
       Receiver browser → Received section
```

- `server.js` serves the static page from `public/` and provides the API.
- Devices are identified by their network IP address; the server computer is identified as `host`.
- Messages are stored in `data/inbox.json`. Uploaded files are stored on the server's disk in `uploads/`, separated by recipient where applicable.
- The server sends live updates using Server-Sent Events. The browser also refreshes the inbox every 10 seconds as a fallback.
- Deleting a message removes it from the inbox data; deleting a file removes it from disk.
- On Render, the app uses the platform-provided `PORT`; when `RENDER` is set, visitors share the hosted inbox and file area.

## API overview

| Method | Endpoint | Purpose |
| --- | --- | --- |
| `GET` | `/api/health` | Check that the server is reachable |
| `GET` | `/api/network` | Get server network information |
| `GET` | `/api/devices` | List devices with the app open |
| `GET` | `/api/events` | Receive live updates (Server-Sent Events) |
| `POST` | `/api/message` | Send a text message |
| `POST` | `/api/file` | Upload and deliver a file |
| `GET` | `/api/inbox` | List messages for the requesting device |
| `DELETE` | `/api/inbox/:id` | Delete a message for the requesting device |
| `GET` | `/api/files` | List files for the requesting device |
| `DELETE` | `/api/files/:name` | Delete a file for the requesting device |

## Troubleshooting

- **Another device cannot connect:** use the server's LAN IP, not `localhost`; check that both devices are on the same network and that the firewall allows the server port.
- **A device is missing:** open the app on that device and keep the page open.
- **No notification sound:** tap **Enable sound** on the receiver page and check the browser tab and device volume.
- **Uploads fail:** confirm the file is no larger than 20 MB and restart the server after backend changes with `Ctrl+C`, then `npm start`.

## Network and privacy note

This app is intended for a trusted local network. The local HTTP setup does not provide user authentication or encrypted transport. Anyone who can reach the server may be able to interact with it; do not expose it to an untrusted network without adding appropriate security.
