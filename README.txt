Local HTML Data Importer

How to use:
1. Open PowerShell in this folder.
2. Set an application encryption secret (PowerShell):
   $env:APP_SECRET="use-a-long-random-secret-here"
   Optional guest/server AI key: $env:OPENAI_API_KEY="your-api-key"
   Optional model override: $env:OPENAI_MODEL="gpt-5.4-mini"
3. Run: node server.js
4. Open: http://localhost:3000
5. Continue as a guest, or create an account and sign in.
6. Select one or more saved organisation list HTML files.
7. Click Import and Collect Details.
8. Use AI Data Assistant to chat, add custom fields, or update table rows.
9. Data is saved in browser localStorage and can be downloaded as JSON or CSV.

Authentication and database:
- Guest users can import, collect, edit and export scraper data without signing in.
- Accounts, persistent sessions and AI settings are stored in SQLite at data/app.sqlite.
- Passwords use scrypt hashing; login sessions use HttpOnly, SameSite cookies and expire after seven days.
- The SQLite database and .env are excluded from Git.

AI actions:
- General chat and table analysis
- Add or remove custom fields
- Update existing row values by profile URL or organisation name
- Signed-in users can save their own OpenAI API key and model from the dashboard.
- Personal API keys are encrypted with AES-256-GCM using APP_SECRET and never returned to browser code.
- If OPENAI_API_KEY is configured on the server, guest AI chat may use that shared key.

Supported input:
- Normal saved HTML pages
- Chrome view-source HTML files such as C:\Users\Pixel IT\Downloads\1.html

Fields:
company_name, logo, city, address, phone, fax, email, website, profile_url
