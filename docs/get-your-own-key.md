# Fuelway: get your own Google key

Fuelway uses Google Maps for routes, gas prices and weather. The copy of Fuelway Bobby gave you has his key built in, so everything you plan is billed to his Google account. With your own key, your trips use your own free monthly allowance instead. It takes about 15 minutes, once.

**You need:** a Google account and a credit or debit card. Google requires billing to be turned on, but personal use normally stays inside the free monthly allowance, and step 6 puts a hard cap on the weather so a mistake can't run up a bill.

Google changes its screens from time to time, so a button may be worded slightly differently from what's written here.

## 1. Create a project

1. Go to **console.cloud.google.com** and sign in with your Google account.
2. Click the project picker at the top of the page, then **New project**.
3. Name it **Fuelway** and click **Create**. Make sure the new project is selected at the top before going on.

## 2. Turn on billing

1. Open the menu (☰) and choose **Billing**.
2. Link a billing account to the Fuelway project, adding your card if asked.

## 3. Turn on the four Google services Fuelway uses

Open the menu (☰), then **APIs & Services → Library**. Search for each of these and click **Enable**:

1. **Places API (New)**: gas stations, prices and places to eat. Pick the one that says **(New)**, not the older "Places API".
2. **Routes API**: the driving route and times.
3. **Map Tiles API**: the map itself.
4. **Weather API**: the weather along your trip.

## 4. Create your key

1. Open the menu (☰), then **Google Maps Platform → Keys & Credentials**.
2. Click **Create credentials → API key**.
3. Copy the key. It's a long line starting with `AIza`.

## 5. Limit the key to Fuelway's four services

This means that if your key ever leaks, it can only be used for these four things.

1. Open your new key's page (click its name under Keys & Credentials).
2. Under **API restrictions**, choose **Restrict key** and tick the four services from step 3.
3. Click **Save**.

Ticking a service here doesn't turn it on; step 3 does that. You need both.

## 6. Cap the weather at 2,000 requests a day

1. In **Google Maps Platform**, open **Quotas** in the left menu.
2. Set the API dropdown at the top to **Weather API**.
3. Tick the row **"Weather API - Forecast Hours" · Usage per day** and click **Edit quota**.
4. Untick **Unlimited**, enter **2000**, click **Done**, tick **"I understand that this request will remove any overrides."** and click **Submit request**.
5. The row's value should now show 2,000.

If you ever hit the cap, Fuelway still plans your trip and just shows no weather until the cap resets at midnight Pacific time.

## 7. Optional: get an email if you're ever charged

Open the menu (☰), then **Billing → Budgets & alerts → Create budget**. Set a small amount (for example $5) and keep the email alerts on. A budget only emails you; it doesn't stop anything. The weather cap in step 6 is what stops runaway use.

## 8. Put your key into Fuelway

1. Open Fuelway and click **⚙ Settings** at the top (on the phone too).
2. Paste your key and click **Save & test key**.
3. Plan a trip to check it works.

Your key is stored only on that computer or phone, and it's used instead of the built-in key from then on. Do it once on each device you use. To go back to the built-in key, clear the key in Settings.

## What it costs

Google gives each service a free monthly allowance. A trip uses a few route and place lookups, plus weather along the way. The smallest free allowance is for gas-price searches (about 1,000 a month at the time of writing), which is plenty for personal use. Check Google's current pricing if you plan a lot of trips.

## If something doesn't work

- **The map stays blank:** Map Tiles API isn't turned on (step 3) or isn't ticked on the key (step 5).
- **Gas stations or prices fail:** you turned on the older "Places API" instead of **Places API (New)**.
- **No weather:** Weather API isn't turned on or ticked, or the daily cap from step 6 was reached. It comes back after midnight Pacific time.
- **"Save & test key" says the key doesn't work:** check that billing is on (step 2) and that you copied the whole key.

## Keep your key to yourself

Anyone with your key can use it on your account. Don't post it or send it around. If you think it has leaked, delete it under Keys & Credentials and make a new one.
