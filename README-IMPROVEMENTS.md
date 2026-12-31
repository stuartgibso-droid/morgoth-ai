# Morgoth AI — Improved Working Copy

This is an improved working copy of the uploaded Morgoth project. It has not been committed to GitHub or deployed to Vercel, so it does not change the live site.

## Improvements
- Opt-in chat history saved locally in this browser. It is off by default.
- Clear-chat control.
- Search field for private vault notes.
- More accurate wording around cloud processing and local storage.
- Basic API status endpoint (`GET /api/chat`) that reports whether provider keys are configured without revealing secrets.
- Fixed the local development server so it uses the actual Vercel-style API handler.
- Added request-size handling and safer static-file path checks to the local development server.
- Updated the service-worker cache version and activation behaviour so changed app files replace older cached files.
- Removed the unused OpenAI SDK dependency; the current API calls providers with `fetch`.

## Existing functionality retained
- Local private vault notes.
- Learning engine and saved-lesson review.
- Groq main model and Gemini backup/reviewer.
- Research mode and source extraction.
- Technical safety and UK pressure-system accuracy rules.
- Vercel configuration and PWA service worker.

## Important limitations
- The Gemini 13-hour cooldown is held in server-process memory. Serverless instances can restart, so this is best-effort rather than guaranteed persistent cooldown.
- The API has no application-level user authentication or per-user rate limiting. Keep the deployment behind the intended access protection before using it with private material.
- The vault and optional chat history use browser local storage. They are not encrypted; anyone with access to the unlocked browser profile may be able to read them.
- AI review is not proof of factual accuracy or engineering/legal approval.
- The API status endpoint checks whether environment variables exist; it does not verify that provider credentials work.
- A full live-provider test still requires the configured Groq/Gemini credentials and a deployed environment.

## Checks completed
- JavaScript syntax checks for the browser app, API handler, service worker and local server.
- Local HTTP checks for the app homepage, app script and API status route.
- API validation check for an invalid chat mode.
- Static HTML ID uniqueness and required-file checks.
- `npm install --package-lock-only --offline` completed with zero reported vulnerabilities.

## Release checklist
Deploy this copy to a Preview first, then test:
1. Cloud chat with Groq.
2. Research mode and citations.
3. Gemini review and backup.
4. Save, search and delete vault notes.
5. Enable chat saving, refresh, then clear chat.
6. Saved-lesson verification.
7. Check access protection on the production hostname before promoting.
