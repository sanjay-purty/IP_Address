
const express = require("express");
const multer = require("multer");
const fs = require("fs");
const path = require("path");
const os = require("os");
const net = require("net");
const QRCode = require("qrcode");

const app = express();

// Behind a host's proxy (such as Render) this gives the real https address.
app.set("trust proxy", true);
const PORT = Number(process.env.PORT) || 3000;

const UPLOAD_DIR = path.join(__dirname, "uploads");
const DATA_DIR = path.join(__dirname, "data");
const INBOX_FILE = path.join(DATA_DIR, "inbox.json");

fs.mkdirSync(UPLOAD_DIR, { recursive: true });
fs.mkdirSync(DATA_DIR, { recursive: true });

if (!fs.existsSync(INBOX_FILE)) {
    fs.writeFileSync(INBOX_FILE, "[]");
}

app.use(express.json({ limit: "1mb" }));

// Allow requests from other computers on the LAN.
app.use(["/api/health", "/api/message", "/api/file"], (req, res, next) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");

    if (req.method === "OPTIONS") {
        return res.sendStatus(204);
    }

    next();
});

app.use(express.static(path.join(__dirname, "public")));

// Every device is identified by its IP. "host" means this server's computer.
// A hosted copy sits behind a proxy, so there everyone shares one inbox.
function deviceKey(ip) {
    if (process.env.RENDER) return "host";

    ip = String(ip || "").replace(/^::ffff:/, "");

    const own = Object.values(os.networkInterfaces())
        .flat()
        .map(info => info.address);

    return ["", "localhost", "127.0.0.1", "::1", ...own].includes(ip)
        ? "host"
        : ip;
}

const requester = req => deviceKey(req.socket.remoteAddress);

// Who a message or file is for. Returns null if the address is not valid.
function recipient(value) {
    const key = deviceKey(value);
    return key === "host" || net.isIPv4(key) ? key : null;
}

const folderFor = key =>
    key === "host" ? UPLOAD_DIR : path.join(UPLOAD_DIR, key);

// Addresses other devices can really reach: Wi-Fi or cable, not the virtual
// adapters of WSL, Hyper-V, VirtualBox, VMware or Docker.
const VIRTUAL = /vethernet|wsl|hyper-v|virtualbox|vmware|vbox|docker|veth|virbr|^br-|bluetooth|loopback|tailscale|zerotier/i;

function lanAddresses() {
    const found = [];

    for (const [name, list] of Object.entries(os.networkInterfaces())) {
        for (const info of list || []) {
            if (info.family === "IPv4" && !info.internal && !info.address.startsWith("169.254.")) {
                found.push({ name, address: info.address });
            }
        }
    }

    const real = found.filter(item => !VIRTUAL.test(item.name));

    return (real.length ? real : found).map(item => item.address);
}

function getInbox() {
    try {
        return JSON.parse(fs.readFileSync(INBOX_FILE, "utf8"));
    } catch {
        return [];
    }
}

function saveInbox(messages) {
    fs.writeFileSync(
        INBOX_FILE,
        JSON.stringify(messages, null, 2)
    );
}

// Health check: sender uses this to check receiver availability.
app.get("/api/health", (req, res) => {
    res.json({
        success: true,
        device: os.hostname(),
        message: "Device is online"
    });
});

// Receive a real text message.
app.post("/api/message", (req, res) => {
    const { message } = req.body || {};

    if (typeof message !== "string" || !message.trim()) {
        return res.status(400).json({
            success: false,
            message: "Message cannot be empty"
        });
    }

    if (message.length > 5000) {
        return res.status(400).json({
            success: false,
            message: "Message must be 5000 characters or fewer"
        });
    }

    // The name is only a label: keep it a short piece of text.
    const sender = typeof req.body.sender === "string"
        ? req.body.sender.trim().slice(0, 40)
        : "";

    const to = recipient(req.body.to);

    if (!to) {
        return res.status(400).json({
            success: false,
            message: "Invalid receiver IP address"
        });
    }

    const inbox = getInbox();

    const newMessage = {
        to,
        fromIp: requester(req) === "host" ? lanAddress() : requester(req),
        id: Date.now().toString(),
        sender: sender || "Unknown device",
        message: message.trim(),
        time: new Date().toISOString()
    };

    inbox.push(newMessage);
    saveInbox(inbox);
    notify(to);

    console.log("Message received:", newMessage);

    res.json({
        success: true,
        message: "Message delivered successfully",
        data: newMessage
    });
});

// Real-time updates and notifications : each open page is told when something arrives for it.
const listeners = new Map();
const deviceNames = new Map();
const MAX_CONNECTED_DEVICES = 20;
const DEVICE_LIMIT_MESSAGE =
    "This server already has 20 connected devices (excluding the server). Try again after a device disconnects.";

function connectedDeviceKeys() {
    return new Set([...listeners.values()].filter(key => key !== "host"));
}

function isAtDeviceLimit(key) {
    const connected = connectedDeviceKeys();
    return key !== "host" &&
        !connected.has(key) &&
        connected.size >= MAX_CONNECTED_DEVICES;
}

app.get("/api/events", (req, res) => {
    const key = requester(req);

    if (isAtDeviceLimit(key)) {
        res.writeHead(200, {
            "Content-Type": "text/event-stream",
            "Cache-Control": "no-cache",
            "Connection": "keep-alive"
        });
        res.write("event: capacity\ndata: " + DEVICE_LIMIT_MESSAGE + "\n\n");
        return res.end();
    }

    res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        "Connection": "keep-alive"
    });
    res.write("retry: 2000\n\n");
    listeners.set(res, key);
    broadcastDevices();
    req.on("close", () => {
        listeners.delete(res);
        broadcastDevices();
    });
});

// Tell every open page that a device joined or left.
function broadcastDevices() {
    for (const res of listeners.keys()) {
        res.write("data: devices\n\n");
    }
}

// A quiet line every 25 seconds stops proxies from closing idle connections.
setInterval(() => {
    for (const res of listeners.keys()) {
        res.write(": keep-alive\n\n");
    }
}, 25000).unref();

function lanAddress() {
    return lanAddresses()[0] || "127.0.0.1";
}

// QR code that opens this server's page on another device.
app.get("/api/qr", async (req, res) => {
    const ip = String(req.query.ip || "");

    const url = lanAddresses().includes(ip)
        ? "http://" + ip + ":" + PORT
        : req.protocol + "://" + req.get("host");

    try {
        const svg = await QRCode.toString(url, { type: "svg", margin: 1, width: 280 });

        res.type("image/svg+xml").send(svg);
    } catch (error) {
        res.status(500).json({ success: false, message: "Could not make the QR code" });
    }
});

app.post("/api/device-name", (req, res) => {
    const name = typeof req.body.name === "string"
        ? req.body.name.trim().slice(0, 40)
        : "";

    if (!name) {
        return res.status(400).json({
            success: false,
            message: "Device name cannot be empty"
        });
    }

    const key = requester(req);

    if (isAtDeviceLimit(key)) {
        return res.status(429).json({ success: false, message: DEVICE_LIMIT_MESSAGE });
    }

    deviceNames.set(key, name);
    broadcastDevices();

    res.json({ success: true, name });
});

// Devices that have this server's page open right now.
app.get("/api/devices", (req, res) => {
    const me = requester(req);

    res.json([...new Set(listeners.values())].map(key => ({
        ip: key === "host" ? lanAddress() : key,
        name: deviceNames.get(key) || (key === "host" ? "Server" : key),
        server: key === "host",
        you: key === me
    })));
});

function notify(key) {
    for (const [res, owner] of listeners) {
        if (owner === key) {
            res.write("data: inbox\n\n");
        }
    }
}

// Is this IP a device that has the page open on this server?
app.get("/api/device", (req, res) => {
    const key = recipient(req.query.ip);

    res.json({
        connected: key === "host" || [...listeners.values()].includes(key)
    });
});

// Configure file uploads.
const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        cb(null, UPLOAD_DIR);
    },

    filename: (req, file, cb) => {
        const safeName = path.basename(file.originalname)
            .replace(/[^a-zA-Z0-9._-]/g, "_");

        // A random tail keeps two uploads in the same millisecond apart.
        const unique = Date.now() + String(Math.floor(Math.random() * 1000)).padStart(3, "0");

        cb(null, unique + "-" + safeName);
    }
});

const upload = multer({
    storage,
    limits: {
        fileSize: 20 * 1024 * 1024
    }
});

// Receive an actual file.
app.post("/api/file", upload.single("file"), (req, res) => {
    if (!req.file) {
        return res.status(400).json({
            success: false,
            message: "No file selected"
        });
    }

    const to = recipient(req.body.to);

    if (!to) {
        fs.unlinkSync(req.file.path);
        return res.status(400).json({
            success: false,
            message: "Invalid receiver IP address"
        });
    }

    if (to !== "host") {
        fs.mkdirSync(folderFor(to), { recursive: true });
        fs.renameSync(req.file.path, path.join(folderFor(to), req.file.filename));
    }

    const fileInfo = {
        name: req.file.originalname,
        savedAs: req.file.filename,
        size: req.file.size,
        receivedAt: new Date().toISOString()
    };

    console.log("File received:", fileInfo);
    notify(to);

    res.json({
        success: true,
        message: "File received successfully",
        file: fileInfo
    });
});

// Files a browser can safely show on its own. Anything else (including SVG and
// HTML, which can run scripts) is only offered as a download.
const VIEWABLE = {
    ".jpg": "image", ".jpeg": "image", ".png": "image", ".gif": "image",
    ".webp": "image", ".bmp": "image",
    ".pdf": "pdf",
    ".mp4": "video", ".webm": "video",
    ".mp3": "audio", ".wav": "audio", ".ogg": "audio",
    ".txt": "text"
};

const kindOf = name => VIEWABLE[path.extname(name).toLowerCase()] || "other";

// List the files sent to the device that is asking.
app.get("/api/files", (req, res) => {
    const folder = folderFor(requester(req));

    const files = !fs.existsSync(folder) ? [] :
        fs.readdirSync(folder, { withFileTypes: true })
            .filter(entry => entry.isFile())
            .map(entry => entry.name)
            .sort()
            .reverse()
            .map(savedAs => ({
                savedAs,
                kind: kindOf(savedAs),
                name: savedAs.replace(/^\d+-/, ""),
                size: fs.statSync(path.join(folder, savedAs)).size
            }));

    res.json(files);
});

app.delete("/api/files/:name", (req, res, next) => {
    const { name } = req.params;

    if (!/^[a-zA-Z0-9._-]+$/.test(name) || name === "." || name === "..") {
        return res.status(400).json({ success: false, message: "Invalid file name" });
    }

    const owner = requester(req);
    const filePath = path.join(folderFor(owner), name);

    fs.unlink(filePath, error => {
        if (error) {
            if (error.code === "ENOENT") {
                return res.status(404).json({ success: false, message: "File not found" });
            }

            return next(error);
        }

        notify(owner);
        res.json({ success: true });
    });
});

// Images, PDFs, audio, video and text open in the browser. Everything else, and
// any link ending in ?download=1, is saved to the device with its real name.
app.get("/api/files/:name", (req, res) => {
    const name = path.basename(req.params.name);
    const root = folderFor(requester(req));

    if (!fs.existsSync(path.join(root, name))) {
        return res.status(404).json({ success: false, message: "File not found" });
    }

    const original = name.replace(/^\d+-/, "");

    res.setHeader("X-Content-Type-Options", "nosniff");

    if (req.query.download !== "1" && kindOf(name) !== "other") {
        res.setHeader(
            "Content-Disposition",
            "inline; filename*=UTF-8''" + encodeURIComponent(original)
        );

        return res.sendFile(name, { root });
    }

    res.download(name, original, { root });
});

// Read the messages sent to the device that is asking.
app.get("/api/inbox", (req, res) => {
    const me = requester(req);

    res.json(getInbox().filter(item => (item.to || "host") === me).reverse());
});

app.delete("/api/inbox/:id", (req, res) => {
    const me = requester(req);
    const messages = getInbox();
    const index = messages.findIndex(item =>
        String(item.id) === req.params.id && (item.to || "host") === me
    );

    if (index === -1) {
        return res.status(404).json({ success: false, message: "Message not found" });
    }

    messages.splice(index, 1);
    saveInbox(messages);
    notify(me);
    res.json({ success: true });
});

// Get this computer's LAN IPv4 addresses.
app.get("/api/network", (req, res) => {
    res.json({
        hostname: os.hostname(),
        port: PORT,
        addresses: lanAddresses(),
        you: requester(req)
    });
});

// Always answer errors as JSON so the sender sees the real reason.
app.use((error, req, res, next) => {
    console.error(error.message);

    const tooLarge = error.code === "LIMIT_FILE_SIZE";

    res.status(tooLarge ? 413 : error.status || 500).json({
        success: false,
        message: tooLarge ? "File must be 20 MB or smaller" : error.message
    });
});

app.listen(PORT, "0.0.0.0", (error) => {
    if (error) {
        console.error(error.code === "EADDRINUSE"
            ? "Port " + PORT + " is already in use. The server may already be running."
            : error.message);
        process.exit(1);
    }

    console.log("\n================================");
    console.log(" REAL IP TRANSFER SERVER STARTED");
    console.log("================================");
    console.log("Open on this computer:");
    console.log("http://localhost:" + PORT);

    for (const address of lanAddresses()) {
        console.log("LAN address: http://" + address + ":" + PORT);
    }

    console.log("================================\n");
});
