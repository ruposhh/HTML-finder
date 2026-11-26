# HTML Collector Pro — Original + Rendered HTML

এই সংস্করণে GitHub Pages-এর সীমাবদ্ধ Proxy fetching বাদ দিয়ে Playwright/Chromium Backend ব্যবহার করা হয়েছে। Frontend-এ `Both` ডিফল্ট: প্রতিটি URL-এর `original.html`, `rendered.html`, `assets.json` ও `README.txt` ZIP-এর আলাদা ফোল্ডারে থাকবে।

## কী কী লাগে

- Node.js 20+
- Docker (সহজ Deploy-এর জন্য সুপারিশকৃত)
- Playwright Chromium (Docker image-এ আগে থেকেই আছে)

## লোকালি চালানো

```bash
npm install
npx playwright install --with-deps chromium
npm start
```

তারপর `http://localhost:3000` খুলুন। Backend এবং Frontend একই সার্ভারে থাকলে Backend API URL খালি রাখুন।

## Docker দিয়ে চালানো

```bash
docker build -t html-collector-pro .
docker run --rm -p 3000:3000 \
  -e API_TOKEN='একটি-লম্বা-random-token' \
  -e ALLOWED_ORIGINS='https://YOUR-USERNAME.github.io' \
  html-collector-pro
```

তারপর `http://localhost:3000` খুলুন। আলাদা GitHub Pages Frontend ব্যবহার করলে More Options-এ Backend API URL (যেমন `https://your-service.example.com`) এবং `API_TOKEN` সেট করলে সেই token দিন।

## Hosting

এই প্রজেক্টটি Docker সমর্থিত Node hosting-এ Deploy করুন (যেমন Render, Railway বা Fly.io)। GitHub Pages শুধু Frontend static hosting; সেখানে Playwright/Chromium চালানো যাবে না। Backend deploy করার পর Frontend-এর Backend API URL-এ Backend-এর HTTPS URL বসান। `ALLOWED_ORIGINS`-এ আপনার GitHub Pages origin দিন, যেমন `https://username.github.io` (শেষে repository path নয়)।

## Environment variables

| Variable | Default | কাজ |
|---|---:|---|
| `PORT` | `3000` | Server port |
| `API_TOKEN` | empty | Optional API access token; production-এ সেট করুন |
| `ALLOWED_ORIGINS` | empty (any origin) | Comma-separated allowed browser origins; production-এ সেট করুন |
| `MAX_URLS` | `10` | প্রতি Request-এ সর্বোচ্চ URL |
| `NAV_TIMEOUT_MS` | `30000` | Navigation timeout |
| `MAX_HTML_BYTES` | `5242880` | প্রতি পেজে Original + Rendered HTML-এর সর্বোচ্চ মোট bytes |

## ZIP ফরম্যাট

```text
collected_html_pages.zip
  example.com_page_1/
    original.html
    rendered.html
    assets.json
    README.txt
```

`assets.json`-এ পেজের URL, final URL, title, HTTP status, resource URL/type, canonical/description এবং DOM থেকে পাওয়া link/image/script/style URL-এর তালিকা থাকে। Resource ফাইলগুলো নিজে থেকে ZIP-এ ডাউনলোড করা হয় না।

## সীমাবদ্ধতা ও নিরাপত্তা

- Login/CAPTCHA/Cloudflare বা অন্য Access Control bypass করা হয় না; সাইট অনুমতি না দিলে সংগ্রহ ব্যর্থ হতে পারে।
- Original HTML হলো navigation response-এর HTML body; Rendered HTML হলো JavaScript চালানোর পর DOM serialization। এগুলো সব সময় এক নয়।
- Dynamic content load হওয়ার জন্য 2.5 সেকেন্ড অপেক্ষা করে, এরপর সর্বোচ্চ 5 সেকেন্ড network-idle-এর চেষ্টা করে। কিছু SPA আরও সময় চাইতে পারে।
- Private/local IP, localhost এবং reserved address-এ Request আটকানোর validation আছে; তবুও production deployment-এ egress firewall এবং access token ব্যবহার করুন।
- Public website scrape করার আগে সাইটের Terms, robots policy, copyright এবং আপনার অনুমতি/আইনি অধিকার মেনে চলুন।
- API-তে rate limit আছে। বড় batch-এ সর্বোচ্চ 10টি করে URL পাঠানো হয়।
- Claude-এ বিশ্লেষণের জন্য `original.html`, `rendered.html`, `assets.json` দিন। Website-এর visual appearance বিচার করতে screenshot-ও সহায়ক হতে পারে; এই সংস্করণ screenshot সংগ্রহ করে না।
