const puppeteer = require('puppeteer');
const fs = require('fs');
const path = require('path');

const SESSION_FILE = path.join(__dirname, 'bahtsold_session.json');

async function main() {
    // Look for Google Chrome
    const chromePaths = [
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'
    ];
    let executablePath;
    for (const pathVal of chromePaths) {
        if (fs.existsSync(pathVal)) {
            executablePath = pathVal;
            break;
        }
    }

    const launchOptions = {
        headless: false,
        defaultViewport: null,
        args: [
            '--start-maximized',
            '--disable-blink-features=AutomationControlled'
        ]
    };
    if (executablePath) {
        launchOptions.executablePath = executablePath;
    }

    let browser;
    try {
        browser = await puppeteer.launch(launchOptions);
        const page = await browser.newPage();
        
        await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36');

        if (fs.existsSync(SESSION_FILE)) {
            try {
                const cookiesJson = fs.readFileSync(SESSION_FILE, 'utf-8');
                const cookies = JSON.parse(cookiesJson);
                await page.setCookie(...cookies);
            } catch (err) {
                console.error("Failed to load cookies", err);
            }
        }

        await page.goto('https://bahtsold.com/dashboard/my-ads/pending', {
            waitUntil: 'networkidle2',
            timeout: 30000
        });

        // Wait indefinitely until the user closes the browser manually
        await new Promise(resolve => {
            browser.on('disconnected', resolve);
        });

    } catch (error) {
        console.error(error);
        if (browser) {
            try {
                await browser.close();
            } catch (e) {}
        }
        process.exit(1);
    }
}

main();
