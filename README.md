# Bulk HTML Collector to ZIP & Share

A clean, mobile-friendly web app hosted on GitHub Pages that fetches HTML or clean text from multiple URLs, bundles them into a `.zip` archive, and shares files directly via the mobile Web Share API (e.g., to Claude).

## Features
- Bulk URL fetching with automatic proxy fallback (`AllOrigins` -> `CodeTabs`)
- Content modes: **Raw HTML**, **Clean HTML** (strips scripts/styles), and **Plain Text**
- Instant `.zip` download with customizable filename
- One-tap mobile file sharing to Claude via Web Share API (`.txt` or `.html` per file, or `.zip`)
- Auto-saved URL input in browser `localStorage`, size summary, and one-tap **Retry Failed**
