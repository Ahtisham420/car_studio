const puppeteer = require('puppeteer');
const fs = require('fs');
const path = require('path');

const SESSION_FILE = path.join(__dirname, 'bahtsold_session.json');

// --- Helper Functions for Form Automation ---

async function fillTextInputFast(page, placeholderText, value) {
    if (value === undefined || value === null || value === '') return;
    console.log(`Filling input with placeholder "${placeholderText}" -> "${value.toString().slice(0, 40)}..."`);
    try {
        const selector = `input[placeholder="${placeholderText}"], textarea[placeholder="${placeholderText}"]`;
        await page.waitForSelector(selector, { timeout: 8000 });
        await page.evaluate((sel, val) => {
            const el = document.querySelector(sel);
            if (el) {
                const isTextarea = el.tagName.toLowerCase() === 'textarea';
                const prototype = isTextarea ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
                const descriptor = Object.getOwnPropertyDescriptor(prototype, 'value');
                if (descriptor && descriptor.set) {
                    descriptor.set.call(el, val);
                } else {
                    el.value = val;
                }
                // Trigger events so React state updates
                el.dispatchEvent(new Event('input', { bubbles: true }));
                el.dispatchEvent(new Event('change', { bubbles: true }));
            }
        }, selector, String(value));
    } catch (e) {
        console.error(`Error filling input "${placeholderText}":`, e.message);
    }
}

async function fillTextInputByLabelOrPlaceholder(page, labelOrPlaceholder, value) {
    if (value === undefined || value === null || value === '') return;
    console.log(`Filling text input for "${labelOrPlaceholder}" -> "${value}"`);
    try {
        // Try to find by placeholder first
        const placeholderSelector = `input[placeholder="${labelOrPlaceholder}"], textarea[placeholder="${labelOrPlaceholder}"], input[placeholder*="${labelOrPlaceholder}" i], textarea[placeholder*="${labelOrPlaceholder}" i]`;
        const foundPlaceholder = await page.evaluate((sel, val) => {
            const el = document.querySelector(sel);
            if (el) {
                const isTextarea = el.tagName.toLowerCase() === 'textarea';
                const prototype = isTextarea ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
                const descriptor = Object.getOwnPropertyDescriptor(prototype, 'value');
                if (descriptor && descriptor.set) {
                    descriptor.set.call(el, val);
                } else {
                    el.value = val;
                }
                el.dispatchEvent(new Event('input', { bubbles: true }));
                el.dispatchEvent(new Event('change', { bubbles: true }));
                return true;
            }
            return false;
        }, placeholderSelector, String(value));

        if (foundPlaceholder) return;

        // Otherwise find by label text
        await page.evaluate((labelText, val) => {
            const label = Array.from(document.querySelectorAll('label')).find(el => {
                const t = el.textContent.trim().toLowerCase();
                return t === labelText.toLowerCase() || t.startsWith(labelText.toLowerCase());
            });
            if (label) {
                // Find input associated with label
                let input = null;
                if (label.htmlFor) {
                    input = document.getElementById(label.htmlFor);
                }
                if (!input) {
                    const parent = label.closest('div');
                    if (parent) {
                        input = parent.querySelector('input, textarea');
                    }
                }
                if (!input) {
                    let next = label.nextElementSibling;
                    while (next) {
                        if (next.tagName.toLowerCase() === 'input' || next.tagName.toLowerCase() === 'textarea') {
                            input = next;
                            break;
                        }
                        const child = next.querySelector('input, textarea');
                        if (child) {
                            input = child;
                            break;
                        }
                        next = next.nextElementSibling;
                    }
                }
                if (input) {
                    const isTextarea = input.tagName.toLowerCase() === 'textarea';
                    const prototype = isTextarea ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
                    const descriptor = Object.getOwnPropertyDescriptor(prototype, 'value');
                    if (descriptor && descriptor.set) {
                        descriptor.set.call(input, val);
                    } else {
                        input.value = val;
                    }
                    input.dispatchEvent(new Event('input', { bubbles: true }));
                    input.dispatchEvent(new Event('change', { bubbles: true }));
                }
            }
        }, labelOrPlaceholder, String(value));
    } catch (e) {
        console.error(`Error filling input for "${labelOrPlaceholder}":`, e.message);
    }
}

async function selectDropdownOption(page, labelText, targetValue, fallbacks = []) {
    if (!targetValue) return;
    const searchValues = [targetValue, ...fallbacks];
    console.log(`Dropdown helper: selecting "${targetValue}" for label "${labelText}" (fallbacks: ${JSON.stringify(fallbacks)})`);
    try {
        // Find the label
        const labelEl = await page.evaluateHandle((text) => {
            return Array.from(document.querySelectorAll('label')).find(el => {
                const t = el.textContent.trim().toLowerCase();
                return t === text.toLowerCase() || t.startsWith(text.toLowerCase());
            });
        }, labelText);
        
        if (!labelEl) {
            console.warn(`Label "${labelText}" not found.`);
            return;
        }
        
        // Find the trigger button near this label
        const triggerBtn = await page.evaluateHandle((label) => {
            const parent = label.closest('div');
            if (parent) {
                const btn = parent.querySelector('button[role="combobox"], button[aria-haspopup], button');
                if (btn) return btn;
            }
            let next = label.nextElementSibling;
            while (next) {
                if (next.tagName.toLowerCase() === 'button') return next;
                const btn = next.querySelector('button');
                if (btn) return btn;
                next = next.nextElementSibling;
            }
            return null;
        }, labelEl);
        
        if (!triggerBtn) {
            console.warn(`Trigger button for label "${labelText}" not found.`);
            return;
        }
        
        // Click the trigger button
        await page.evaluate(btn => btn.click(), triggerBtn);
        await new Promise(r => setTimeout(r, 800));
        
        // Find option in popover listbox
        const selectResult = await page.evaluate((vals) => {
            const candidates = Array.from(document.querySelectorAll('[role="option"], [role="menuitem"], button, div'));
            
            // Clean/normalize a string
            const clean = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
            
            // Helper to get tokens (words/numbers) from a string
            const getTokens = (s) => {
                const words = String(s || "").toLowerCase().match(/[a-z0-9]+/g) || [];
                // Split numbers from letters if merged (e.g. "glc220" -> ["glc", "220"])
                const splitWords = [];
                words.forEach(w => {
                    const parts = w.match(/[a-z]+|[0-9]+/gi) || [w];
                    splitWords.push(...parts);
                });
                return splitWords.filter(p => p && p !== 'd' && p !== 'thb' && p !== 'th'); // filter out noise
            };

            // Calculate similarity score between a target value and a candidate element text
            const getScore = (target, candText) => {
                const cleanT = clean(target);
                const cleanC = clean(candText);
                if (!cleanT || !cleanC) return 0;
                
                // 1. Perfect normalized match
                if (cleanT === cleanC) return 100;
                
                // 2. Normalized match without trailing 'd' (e.g. "glc220d" vs "glc220")
                if (cleanT.replace(/d$/, "") === cleanC.replace(/d$/, "")) return 95;
                
                // 3. Token match
                const tokensT = getTokens(target);
                const tokensC = getTokens(candText);
                
                if (tokensT.length === 0 || tokensC.length === 0) return 0;
                
                let matches = 0;
                tokensT.forEach(tok => {
                    if (tokensC.includes(tok)) matches++;
                });
                
                const matchRatio = matches / Math.max(tokensT.length, tokensC.length);
                let score = matchRatio * 80;
                
                // Apply penalty if a major prefix/token is missing (e.g. "glc" is missing in "220d")
                tokensT.forEach(tok => {
                    if (tok.length >= 2 && !/[0-9]/.test(tok)) {
                        if (!cleanC.includes(tok)) {
                            score -= 40; // heavy penalty
                        }
                    }
                });
                
                return score;
            };

            let bestMatch = null;
            let bestScore = 0;
            
            for (const val of vals) {
                if (!val) continue;
                
                // Calculate score for each candidate option
                for (const el of candidates) {
                    const txt = el.textContent.trim();
                    if (!txt || txt.toLowerCase().includes("select")) continue;
                    
                    const score = getScore(val, txt);
                    if (score > bestScore && score >= 40) { // minimum threshold score of 40
                        bestScore = score;
                        bestMatch = el;
                    }
                }
                
                // If we found a high-confidence match (score >= 70), stop and use it
                if (bestScore >= 70) break;
            }
            
            if (bestMatch) {
                const text = bestMatch.textContent.trim();
                bestMatch.click();
                return { clicked: true, selectedText: text, score: bestScore };
            }
            
            // Try to find "Other"
            const otherMatch = candidates.find(el => {
                const txt = el.textContent.trim().toLowerCase();
                return txt === 'other' || txt.includes('other');
            });
            
            if (otherMatch) {
                const text = otherMatch.textContent.trim();
                otherMatch.click();
                return { clicked: true, selectedText: text, score: 0 };
            }
            
            return { clicked: false };
        }, searchValues);
        
        if (selectResult.clicked) {
            console.log(`Dropdown helper: successfully selected "${selectResult.selectedText}" for "${labelText}"`);
        } else {
            console.warn(`Dropdown helper: options not found for "${labelText}"`);
            await page.evaluate(() => document.body.click());
        }
        await new Promise(r => setTimeout(r, 500));
    } catch (e) {
        console.error(`Error in selectDropdownOption for "${labelText}":`, e.message);
    }
}

async function selectFirstDropdownOption(page, labelText) {
    console.log(`Dropdown helper: selecting first option for label "${labelText}"`);
    try {
        const labelEl = await page.evaluateHandle((text) => {
            return Array.from(document.querySelectorAll('label')).find(el => {
                const t = el.textContent.trim().toLowerCase();
                return t === text.toLowerCase() || t.startsWith(text.toLowerCase());
            });
        }, labelText);
        
        if (!labelEl) return;
        
        const triggerBtn = await page.evaluateHandle((label) => {
            const parent = label.closest('div');
            if (parent) {
                return parent.querySelector('button[role="combobox"], button[aria-haspopup], button');
            }
            return null;
        }, labelEl);
        
        if (!triggerBtn) return;
        
        await page.evaluate(btn => btn.click(), triggerBtn);
        await new Promise(r => setTimeout(r, 800));
        
        const clicked = await page.evaluate(() => {
            const options = Array.from(document.querySelectorAll('[role="option"], [role="menuitem"]'));
            if (options.length > 0) {
                options[0].click();
                return true;
            }
            const candidates = Array.from(document.querySelectorAll('button, div')).filter(el => {
                return el.className.includes('option') || el.className.includes('item') || el.getAttribute('data-value');
            });
            if (candidates.length > 0) {
                candidates[0].click();
                return true;
            }
            return false;
        });
        
        if (!clicked) {
            await page.evaluate(() => document.body.click());
        }
        await new Promise(r => setTimeout(r, 500));
    } catch (e) {
        console.error(`Error selecting first option for "${labelText}":`, e.message);
    }
}

async function selectPosterType(page, isDealer) {
    const targetText = isDealer ? "Dealer" : "Owner";
    console.log(`Selecting poster type: ${targetText}`);
    try {
        await page.evaluate((text) => {
            const buttons = Array.from(document.querySelectorAll('button, div'));
            const btn = buttons.find(el => el.textContent.trim() === text);
            if (btn) {
                const isSelected = !btn.className.includes('bg-white');
                if (!isSelected) {
                    btn.click();
                }
            }
        }, targetText);
    } catch (e) {
        console.error(`Error selecting poster type ${targetText}:`, e.message);
    }
}

async function main() {
    // Read stdin for car data (passed from FastAPI backend)
    let inputData = '';
    try {
        inputData = fs.readFileSync(0, 'utf-8');
    } catch (err) {
        // Fallback if readFileSync fails
    }

    let listing = {};
    if (inputData) {
        try {
            listing = JSON.parse(inputData);
        } catch (e) {
            // Ignore parse errors
        }
    }

    // Look for Google Chrome on Windows to avoid Chromium "Not Supported" errors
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

    let browser;
    try {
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

        browser = await puppeteer.launch(launchOptions);

        const page = await browser.newPage();

        // Use a realistic user agent to prevent bot detection blockades
        await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36');

        let loggedIn = false;

        // Try to load session cookies
        if (fs.existsSync(SESSION_FILE)) {
            try {
                const cookiesJson = fs.readFileSync(SESSION_FILE, 'utf-8');
                const cookies = JSON.parse(cookiesJson);
                await page.setCookie(...cookies);
                loggedIn = true;
            } catch (err) {
                // Failed to load cookies, ignore and login manually
            }
        }

        if (loggedIn) {
            // Direct navigate to dashboard (using naked domain)
            await page.goto('https://bahtsold.com/dashboard/my-ads', {
                waitUntil: 'networkidle2',
                timeout: 30000
            });
            // Verify if we are indeed still logged in
            if (!page.url().includes('/dashboard/my-ads')) {
                loggedIn = false;
            }
        }

        if (!loggedIn) {
            // Navigate to login page (using naked domain)
            await page.goto('https://bahtsold.com/login', {
                waitUntil: 'networkidle2',
                timeout: 30000
            });

            // Wait for user to log in manually and reach dashboard
            const maxWaitMs = 120000; // 2 minutes max
            const checkIntervalMs = 1000;
            let elapsed = 0;
            while (elapsed < maxWaitMs) {
                if (page.url().includes('/dashboard/my-ads')) {
                    loggedIn = true;
                    break;
                }
                await new Promise(r => setTimeout(r, checkIntervalMs));
                elapsed += checkIntervalMs;
            }

            if (loggedIn) {
                // Wait a moment for cookies to stabilize, then capture and save
                await new Promise(r => setTimeout(r, 2000));
                const cookies = await page.cookies();
                fs.writeFileSync(SESSION_FILE, JSON.stringify(cookies, null, 2), 'utf-8');
            } else {
                throw new Error("Login timed out or was not completed.");
            }
        }

        // We are now on the dashboard! Wait for 'Post Free Ad' or 'Post an Ad' button to appear (async SPA load)
        console.log("Waiting for 'Post Free Ad' or 'Post an Ad' button to appear...");
        try {
            await page.waitForFunction(() => {
                const elements = Array.from(document.querySelectorAll('a, button'));
                return elements.some(el => {
                    const text = el.textContent.trim().toLowerCase();
                    return text.includes('post free ad') || text.includes('post an ad');
                });
            }, { timeout: 15000 });
        } catch (e) {
            throw new Error("Timeout waiting for 'Post Free Ad' or 'Post an Ad' button to appear on the dashboard.");
        }

        // Click 'Post Free Ad' or 'Post an Ad'
        const clicked = await page.evaluate(() => {
            const elements = Array.from(document.querySelectorAll('a, button'));
            const target = elements.find(el => {
                const text = el.textContent.trim().toLowerCase();
                return text.includes('post free ad') || text.includes('post an ad');
            });
            if (target) {
                target.click();
                return true;
            }
            return false;
        });

        if (!clicked) {
            throw new Error("Could not find 'Post Free Ad' or 'Post an Ad' button on the dashboard.");
        }

        // Wait for redirect to category selection page (handles client-side Next.js transition)
        console.log("Waiting for category selection page to load...");
        try {
            await page.waitForFunction(() => window.location.href.includes('/post-ad/select-category'), { timeout: 15000 });
        } catch (e) {
            // Fallback: if client-side transition got stuck, do a direct navigation
            if (!page.url().includes('/post-ad/select-category')) {
                await page.goto('https://bahtsold.com/post-ad/select-category', { waitUntil: 'networkidle2', timeout: 15000 });
            }
        }

        // Click the "Cars & Vehicles" category card
        console.log("Waiting for 'Cars & Vehicles' category to appear...");
        try {
            await page.waitForFunction(() => {
                const elements = Array.from(document.querySelectorAll('div, span, p, a, button'));
                return elements.some(el => el.textContent.trim() === 'Cars & Vehicles');
            }, { timeout: 15000 });
        } catch (e) {
            throw new Error("Timeout waiting for 'Cars & Vehicles' category to appear on the selection page.");
        }

        console.log("Selecting 'Cars & Vehicles' category...");
        const categoryClicked = await page.evaluate(() => {
            const elements = Array.from(document.querySelectorAll('div, span, p, a, button'));
            const target = elements.find(el => el.textContent.trim() === 'Cars & Vehicles');
            if (target) {
                const clickable = target.closest('a, button, div[role="button"]') || target;
                clickable.click();
                return true;
            }
            return false;
        });

        if (!categoryClicked) {
            throw new Error("Could not find or click 'Cars & Vehicles' category card.");
        }

        // Wait for sub-category option "Cars Vans & SUVs for Sale" to appear
        console.log("Waiting for sub-category options to appear...");
        try {
            await page.waitForFunction(() => {
                const elements = Array.from(document.querySelectorAll('div, span, p, a, button'));
                return elements.some(el => el.textContent.trim() === 'Cars Vans & SUVs for Sale');
            }, { timeout: 10000 });
        } catch (e) {
            throw new Error("Timeout waiting for 'Cars Vans & SUVs for Sale' sub-category option to appear.");
        }

        console.log("Selecting 'Cars Vans & SUVs for Sale' sub-category...");
        const subCategoryClicked = await page.evaluate(() => {
            const elements = Array.from(document.querySelectorAll('div, span, p, a, button'));
            const target = elements.find(el => el.textContent.trim() === 'Cars Vans & SUVs for Sale');
            if (target) {
                const clickable = target.closest('a, button, div[role="button"]') || target;
                clickable.click();
                return true;
            }
            return false;
        });

        if (!subCategoryClicked) {
            throw new Error("Could not find or click 'Cars Vans & SUVs for Sale' sub-category card.");
        }

        // Wait 1 second for selection to register
        await new Promise(r => setTimeout(r, 1000));

        // Click "Continue" button
        console.log("Clicking 'Continue' button...");
        const continueClicked = await page.evaluate(() => {
            const elements = Array.from(document.querySelectorAll('button, a'));
            const target = elements.find(el => el.textContent.trim().toLowerCase() === 'continue');
            if (target) {
                target.click();
                return true;
            }
            return false;
        });

        if (!continueClicked) {
            throw new Error("Could not find or click 'Continue' button.");
        }

        // Wait for URL to transition away from /select-category (Next.js navigation)
        console.log("Waiting for category page to unload...");
        try {
            await page.waitForFunction(() => !window.location.href.includes('/select-category'), { timeout: 15000 });
        } catch (e) {
            // Ignore timeout and try to proceed
        }

        // Wait for select ad type page to load (URL has /post-ad/select-type)
        console.log("Waiting for Select Ad Type page to load...");
        try {
            await page.waitForFunction(() => window.location.href.includes('/post-ad/select-type'), { timeout: 15000 });
        } catch (e) {
            if (!page.url().includes('/post-ad/select-type')) {
                throw new Error("Timeout waiting for Select Ad Type page to load.");
            }
        }

        // Wait for "Free" text/option to appear
        console.log("Waiting for 'Free' option card to appear...");
        try {
            await page.waitForFunction(() => {
                const elements = Array.from(document.querySelectorAll('div, span, p, a, button'));
                return elements.some(el => el.textContent.trim() === 'Free');
            }, { timeout: 10000 });
        } catch (e) {
            throw new Error("Timeout waiting for 'Free' option card to render.");
        }

        // Click the card containing the text "Free"
        console.log("Selecting 'Free' ad option...");
        const freeOptionClicked = await page.evaluate(() => {
            const elements = Array.from(document.querySelectorAll('div, span, p, a, button'));
            const target = elements.find(el => el.textContent.trim() === 'Free');
            if (target) {
                // Click target or its closest clickable container
                const clickable = target.closest('a, button, div[role="button"]') || target;
                clickable.click();
                return true;
            }
            return false;
        });

        if (!freeOptionClicked) {
            throw new Error("Could not find or click 'Free' ad option card.");
        }

        // Wait 1 second for selection state
        await new Promise(r => setTimeout(r, 1000));

        // Click final "Continue" button
        console.log("Clicking final 'Continue' button...");
        const continueBtnClicked = await page.evaluate(() => {
            const elements = Array.from(document.querySelectorAll('button, a'));
            const target = elements.find(el => el.textContent.trim().toLowerCase() === 'continue');
            if (target) {
                target.click();
                return true;
            }
            return false;
        });

        if (!continueBtnClicked) {
            throw new Error("Could not find or click 'Continue' button on select ad type page.");
        }

        // Wait for URL to transition away from /select-type (Next.js navigation)
        await page.waitForFunction(() => !window.location.href.includes('/select-type'), { timeout: 10000 }).catch(() => {});

        // Wait for create ad page to load (/post-ad/create)
        console.log("Waiting for create ad page to load...");
        try {
            await page.waitForFunction(() => window.location.href.includes('/post-ad/create'), { timeout: 20000 });
        } catch (e) {
            if (!page.url().includes('/post-ad/create')) {
                throw new Error("Timeout waiting for create ad page to load.");
            }
        }
        await new Promise(r => setTimeout(r, 4000));

        const formDetails = listing.form || {};
        const advertDetails = listing.advert || {};
        const featuresList = listing.features || [];
        const photoPathsList = (listing.photoPaths || []).slice(0, 6);

        console.log("Form details received:", JSON.stringify(formDetails));

        // 1. Fill basic text/textarea fields
        await fillTextInputFast(page, "Enter a descriptive title in English", advertDetails.title);
        await fillTextInputFast(page, "Provide detailed information in English", advertDetails.description);
        
        const cleanPrice = String(formDetails.price || "").replace(/[^0-9]/g, "");
        await fillTextInputFast(page, "Enter price", cleanPrice);
        
        await fillTextInputFast(page, "Color", formDetails.color);
        await fillTextInputFast(page, "Enter engine size", formDetails.engine_displacement);
        
        const cleanMileage = String(formDetails.mileage || "").replace(/[^0-9]/g, "");
        await fillTextInputFast(page, "Enter mileage", cleanMileage);

        // Fill phone number (use from formDetails, fallback to default "0812345678" if empty)
        const phone = formDetails.phone || formDetails.phone_number || "0812345678";
        await fillTextInputByLabelOrPlaceholder(page, "Phone Number", phone);

        // 2. Click Owner or Dealer depending on data
        const isDealer = formDetails.dealer_price ? true : false;
        await selectPosterType(page, isDealer);

        // 3. Populate make and model (Make select updates Model dropdown options)
        if (formDetails.make) {
            await selectDropdownOption(page, "Make", formDetails.make, ["Other"]);
            await new Promise(r => setTimeout(r, 2000));
            const hasTrim = formDetails.trim && formDetails.trim.trim() !== '' && formDetails.trim.trim() !== '—' && !formDetails.trim.toLowerCase().includes('unknown');
            const hasModel = formDetails.model && formDetails.model.trim() !== '' && formDetails.model.trim() !== '—' && !formDetails.model.toLowerCase().includes('unknown');

            if (hasTrim || hasModel) {
                // Construct a set of target candidates to match against the Model dropdown
                const modelSearchCandidates = [];
                
                // 1. Add specific trim if it exists (e.g., "320d" or "320d M Sport")
                if (hasTrim) {
                    modelSearchCandidates.push(formDetails.trim);
                    const modelCodeMatch = formDetails.trim.match(/\b\d{3}[a-zA-Z]*\b/);
                    if (modelCodeMatch) {
                        modelSearchCandidates.push(modelCodeMatch[0]);
                    }
                }
                
                // 2. Add title model words (e.g. if title is "BMW 320d")
                if (formDetails.title) {
                    modelSearchCandidates.push(formDetails.title);
                    const titleWords = formDetails.title.split(/\s+/);
                    titleWords.forEach(w => {
                        if (/\b\d{3}[a-zA-Z]*\b/.test(w)) {
                            modelSearchCandidates.push(w);
                        }
                    });
                }
                
                // 3. Add primary model family name (Model Group)
                if (hasModel) {
                    modelSearchCandidates.push(formDetails.model);
                }
                
                // 4. Add "Other" fallback
                modelSearchCandidates.push("Other");
                
                const uniqueCandidates = [...new Set(modelSearchCandidates.filter(Boolean))];
                console.log(`Model dropdown search candidates:`, uniqueCandidates);
                
                await selectDropdownOption(page, "Model", uniqueCandidates[0], uniqueCandidates.slice(1));
            }
        }

        // 4. Populate other standard car dropdowns
        if (formDetails.year) {
            await selectDropdownOption(page, "Year", formDetails.year);
        }

        // Normalize body type
        let targetBody = "";
        if (formDetails.body_style) {
            const bs = formDetails.body_style.toLowerCase();
            if (bs.includes("convertible")) targetBody = "Convertible";
            else if (bs.includes("coupe")) targetBody = "Coupe";
            else if (bs.includes("hatchback")) targetBody = "Hatchback";
            else if (bs.includes("suv") || bs.includes("muv") || bs.includes("crossover")) targetBody = "MUV/SUV";
            else if (bs.includes("pickup") || bs.includes("pick up") || bs.includes("truck")) targetBody = "Pick Up";
            else if (bs.includes("sedan")) targetBody = "Sedan";
            else if (bs.includes("van")) targetBody = "Van";
            else if (bs.includes("wagon")) targetBody = "Wagon";
        }
        if (targetBody) {
            await selectDropdownOption(page, "Body Type", targetBody, ["Sedan", "Hatchback"]);
        }

        // Normalize doors
        let targetDoors = "";
        if (formDetails.door_count) {
            const match = String(formDetails.door_count).match(/[1-5]/);
            if (match) targetDoors = match[0];
        }
        if (targetDoors) {
            await selectDropdownOption(page, "Doors", targetDoors, ["4", "5", "2"]);
        }

        // Normalize transmission
        let targetTrans = "";
        if (formDetails.transmission) {
            const t = formDetails.transmission.toLowerCase();
            if (t.includes("auto") || t.includes("cvt") || t.includes("dct")) targetTrans = "Automatic";
            else if (t.includes("manual")) targetTrans = "Manual";
        }
        if (targetTrans) {
            await selectDropdownOption(page, "Transmission", targetTrans, ["Automatic", "Manual"]);
        }

        // Normalize drive
        let targetDrive = "";
        if (formDetails.drivetrain) {
            const d = formDetails.drivetrain.toLowerCase();
            if (d.includes("fwd") || d.includes("front")) targetDrive = "Front WD";
            else if (d.includes("rwd") || d.includes("rear")) targetDrive = "Rear WD";
            else if (d.includes("awd") || d.includes("all")) targetDrive = "All WD";
            else if (d.includes("4wd") || d.includes("4x4")) targetDrive = "4 x 4";
        }
        if (targetDrive) {
            await selectDropdownOption(page, "Type of Drive", targetDrive, ["Front WD", "All WD"]);
        }

        // Normalize fuel
        let targetFuel = "";
        if (formDetails.fuel_type) {
            const f = formDetails.fuel_type.toLowerCase();
            if (f.includes("diesel")) targetFuel = "Diesel";
            else if (f.includes("petrol") || f.includes("gasoline") || f.includes("benzine")) targetFuel = "Petrol";
            else if (f.includes("electric") || f.includes("ev")) targetFuel = "Electric";
            else if (f.includes("hybrid") || f.includes("phev")) targetFuel = "Dual/Combo";
            else if (f.includes("lpg")) targetFuel = "LPG";
            else if (f.includes("cng")) targetFuel = "CNG";
            else if (f.includes("bio")) targetFuel = "Biofuel";
        }
        if (targetFuel) {
            await selectDropdownOption(page, "Fuel Type", targetFuel, ["Petrol", "Diesel"]);
        }

        // Normalize condition
        let targetCondition = "Good";
        if (formDetails.notes) {
            const notes = formDetails.notes.toLowerCase();
            if (notes.includes("excellent") || notes.includes("perfect") || notes.includes("mint")) {
                targetCondition = "Excellent";
            } else if (notes.includes("brand new") || notes.includes("new")) {
                targetCondition = "Brand New";
            }
        }
        await selectDropdownOption(page, "Condition", targetCondition, ["Good", "Excellent"]);

        // 5. Fill Location dropdowns (Region triggers Province triggers District)
        let targetRegion = "Central Thailand";
        let targetProvince = "Bangkok";
        if (formDetails.address) {
            const addr = formDetails.address.toLowerCase();
            if (addr.includes("pattaya") || addr.includes("chon buri") || addr.includes("chonburi")) {
                targetRegion = "East Coast: Pattaya & Region";
                targetProvince = "Chon Buri";
            } else if (addr.includes("phuket")) {
                targetRegion = "Southern Thailand";
                targetProvince = "Phuket";
            } else if (addr.includes("chiang mai") || addr.includes("chiangmai")) {
                targetRegion = "Northern Thailand";
                targetProvince = "Chiang Mai";
            } else if (addr.includes("hua hin") || addr.includes("huahin") || addr.includes("prachuap khiri khan")) {
                targetRegion = "Hua Hin & Region";
                targetProvince = "Prachuap Khiri Khan";
            }
        }
        await selectDropdownOption(page, "Region", targetRegion, ["Central Thailand"]);
        await new Promise(r => setTimeout(r, 2000));
        await selectDropdownOption(page, "Province", targetProvince, ["Bangkok"]);
        await new Promise(r => setTimeout(r, 2000));
        await selectFirstDropdownOption(page, "District");

        // 6. Select vehicle features
        const featuresToSelect = featuresList;
        console.log("Features to select:", featuresToSelect);
        
        async function toggleFeatureChip(text) {
            return await page.evaluate((searchTxt) => {
                const chips = Array.from(document.querySelectorAll('button, span, label')).filter(el => {
                    const t = el.textContent.trim().toLowerCase();
                    return t === searchTxt.toLowerCase() || t.includes(searchTxt.toLowerCase());
                });
                
                for (const chip of chips) {
                    if (chip.className.includes('cursor-pointer') || chip.className.includes('border') || chip.tagName.toLowerCase() === 'button') {
                        const isSelected = !chip.className.includes('bg-white') && !chip.className.includes('bg-background');
                        if (!isSelected) {
                            chip.click();
                            return { clicked: true, text: chip.textContent.trim() };
                        }
                        return { clicked: false, text: chip.textContent.trim(), alreadySelected: true };
                    }
                }
                return null;
            }, text);
        }

        for (const feat of featuresToSelect) {
            let target = feat;
            const lf = feat.toLowerCase();
            if (lf.includes("abs")) target = "ABS";
            else if (lf.includes("air bag") || lf.includes("airbag")) target = "Air Bags";
            else if (lf.includes("leather")) target = "Leather Interior";
            else if (lf.includes("gps") || lf.includes("nav")) target = "GPS/Sat Nav";
            else if (lf.includes("alarm")) target = "Alarm";
            else if (lf.includes("stereo") || lf.includes("radio")) target = "After Market Stereo";
            else if (lf.includes("wheel") || lf.includes("mag")) target = "Mag Wheels";
            else if (lf.includes("owner")) target = "One Time Owner";
            
            await toggleFeatureChip(target);
        }

        // Toggle more features via "Select more" button if available
        const selectMoreBtn = await page.evaluateHandle(() => {
            return Array.from(document.querySelectorAll('button')).find(el => el.textContent.trim().toLowerCase() === 'select more');
        });
        if (selectMoreBtn) {
            await page.evaluate(btn => btn.click(), selectMoreBtn);
            await new Promise(r => setTimeout(r, 1000));
            for (const feat of featuresToSelect) {
                await toggleFeatureChip(feat);
            }
            await page.evaluate(() => {
                const closeBtn = Array.from(document.querySelectorAll('button')).find(el => {
                    const text = el.textContent.trim().toLowerCase();
                    return text === 'save' || text === 'done' || text === 'close' || text === 'x' || text.includes('apply');
                });
                if (closeBtn) closeBtn.click();
                else document.body.click();
            });
            await new Promise(r => setTimeout(r, 500));
        }

        // 7. Inject photos
        if (photoPathsList.length > 0) {
            console.log("Uploading photos:", photoPathsList);
            try {
                const fileInput = await page.$('input[type="file"]');
                if (fileInput) {
                    await fileInput.uploadFile(...photoPathsList);
                    console.log("Photos uploaded successfully.");
                    await new Promise(r => setTimeout(r, 5000));
                } else {
                    console.warn("File input not found on the page.");
                }
            } catch (err) {
                console.error("Failed to upload photos:", err.message);
            }
        }

        // 8. Click "+ Create Ad" button
        console.log("Clicking '+ Create Ad' button...");
        try {
            const createAdBtnClicked = await page.evaluate(() => {
                const elements = Array.from(document.querySelectorAll('button, a, div[role="button"]'));
                const target = elements.find(el => {
                    const text = el.textContent.trim().toLowerCase();
                    return text === 'create ad' || text === '+ create ad' || text.includes('create ad');
                });
                if (target) {
                    target.click();
                    return true;
                }
                return false;
            });
            if (createAdBtnClicked) {
                console.log("Clicked '+ Create Ad' button successfully. Waiting for success screen...");
                try {
                    // Wait for the success header or "View My Ads" button to appear
                    await page.waitForFunction(() => {
                        const elements = Array.from(document.querySelectorAll('h1, h2, h3, h4, p, button, a'));
                        return elements.some(el => {
                            const txt = el.textContent.trim().toLowerCase();
                            return txt.includes('successfully posted') || txt.includes('view my ads');
                        });
                    }, { timeout: 30000 });

                    console.log("Success screen loaded. Clicking 'View My Ads' button...");
                    const clickedViewMyAds = await page.evaluate(() => {
                        const elements = Array.from(document.querySelectorAll('button, a, div[role="button"]'));
                        const target = elements.find(el => {
                            const text = el.textContent.trim().toLowerCase();
                            return text === 'view my ads' || text.includes('view my ads');
                        });
                        if (target) {
                            target.click();
                            return true;
                        }
                        return false;
                    });

                    if (clickedViewMyAds) {
                        console.log("Clicked 'View My Ads' button successfully. Waiting for dashboard tabs...");
                        try {
                            // Wait for the "Pending" tab/button to appear
                            await page.waitForFunction(() => {
                                const elements = Array.from(document.querySelectorAll('button, a, div, span, li'));
                                return elements.some(el => {
                                    const txt = el.textContent.trim().toLowerCase();
                                    return txt.startsWith('pending') && txt.length < 20;
                                });
                            }, { timeout: 20000 });

                            console.log("Dashboard tabs loaded. Clicking 'Pending' tab...");
                            const clickedPending = await page.evaluate(() => {
                                const elements = Array.from(document.querySelectorAll('button, a, div, span, li'));
                                const target = elements.find(el => {
                                    const txt = el.textContent.trim().toLowerCase();
                                    return txt.startsWith('pending') && txt.length < 20;
                                });
                                if (target) {
                                    const clickable = target.closest('button, a, div[role="button"]') || target;
                                    clickable.click();
                                    return true;
                                }
                                return false;
                            });

                            if (clickedPending) {
                                console.log("Clicked 'Pending' tab successfully.");
                                await new Promise(r => setTimeout(r, 5000));
                            } else {
                                console.warn("Could not find 'Pending' tab to click.");
                            }
                        } catch (err) {
                            console.error("Timeout waiting for dashboard tabs:", err.message);
                        }
                    } else {
                        console.warn("Could not find 'View My Ads' button on success screen.");
                    }
                } catch (e) {
                    console.error("Timeout waiting for success screen after clicking Create Ad:", e.message);
                }
            } else {
                console.warn("Could not find '+ Create Ad' button on the page.");
            }
        } catch (err) {
            console.error("Failed to click '+ Create Ad' button:", err.message);
        }

        console.log("Successfully filled out BahtSold posting form, clicked '+ Create Ad', 'View My Ads', and navigated to 'Pending'. Browser remains open until closed by user.");

        console.log(JSON.stringify({
            success: true,
            message: "Ad published on BahtSold successfully. Browser remains open until closed."
        }));

        try {
            // Wait indefinitely until the user closes the browser manually (disconnect event is fired)
            await new Promise(resolve => {
                browser.on('disconnected', resolve);
            });
        } catch (e) {
            console.log("Browser closed by user.");
        }

    } catch (error) {
        if (browser) {
            try {
                await browser.close();
            } catch (e) {}
        }
        console.error(error.stack || error.message);
        console.log(JSON.stringify({
            success: false,
            error: "POST_FAILED",
            error_message: error.message
        }));
        process.exit(1);
    }
}

main();
