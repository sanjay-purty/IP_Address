
const express = require("express");
const multer = require("multer");
const fs = require("fs");
const path = require("path");
const os = require("os");

const app = express();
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
    const { sender, message } = req.body || {};

    if (typeof message !== "string" || !message.trim()) {
        return res.status(400).json({
            success: false,
            message: "Message cannot be empty"
        });
    }

    const inbox = getInbox();

    const newMessage = {
        id: Date.now().toString(),
        sender: sender || "Unknown device",
        message: message.trim(),
        time: new Date().toISOString()
    };

    inbox.push(newMessage);
    saveInbox(inbox);
    notifyInbox();

    console.log("Message received:", newMessage);

    res.json({
        success: true,
        message: "Message delivered successfully",
        data: newMessage
    });
});

// Real-time updates: open pages are told as soon as a message arrives.
const listeners = new Set();

app.get("/api/events", (req, res) => {
    res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        "Connection": "keep-alive"
    });
    res.write("retry: 2000\n\n");
    listeners.add(res);
    req.on("close", () => listeners.delete(res));
});

function notifyInbox() {
    for (const res of listeners) {
        res.write("data: inbox\n\n");
    }
}

// Configure file uploads.
const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        cb(null, UPLOAD_DIR);
    },

    filename: (req, file, cb) => {
        const safeName = path.basename(file.originalname)
            .replace(/[^a-zA-Z0-9._-]/g, "_");

        cb(null, Date.now() + "-" + safeName);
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

    const fileInfo = {
        name: req.file.originalname,
        savedAs: req.file.filename,
        size: req.file.size,
        receivedAt: new Date().toISOString()
    };

    console.log("File received:", fileInfo);
    notifyInbox();

    res.json({
        success: true,
        message: "File received successfully",
        file: fileInfo
    });
});

// List and download the files received on this computer.
app.get("/api/files", (req, res) => {
    const files = fs.readdirSync(UPLOAD_DIR)
        .sort()
        .reverse()
        .map(savedAs => ({
            savedAs,
            name: savedAs.replace(/^\d+-/, ""),
            size: fs.statSync(path.join(UPLOAD_DIR, savedAs)).size
        }));

    res.json(files);
});

app.get("/api/files/:name", (req, res) => {
    res.download(path.basename(req.params.name), { root: UPLOAD_DIR });
});

// Read received messages on this computer.
app.get("/api/inbox", (req, res) => {
    res.json(getInbox().reverse());
});

// Get this computer's LAN IPv4 addresses.
app.get("/api/network", (req, res) => {
    const interfaces = os.networkInterfaces();
    const addresses = [];

    for (const name of Object.keys(interfaces)) {
        for (const info of interfaces[name] || []) {
            if (info.family === "IPv4" && !info.internal) {
                addresses.push(info.address);
            }
        }
    }

    res.json({
        hostname: os.hostname(),
        port: PORT,
        addresses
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

    const interfaces = os.networkInterfaces();

    for (const name of Object.keys(interfaces)) {
        for (const info of interfaces[name] || []) {
            if (info.family === "IPv4" && !info.internal) {
                console.log(
                    "LAN address: http://" + info.address + ":" + PORT
                );
            }
        }
    }

    console.log("================================\n");
});
