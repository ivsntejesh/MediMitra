# Voice service

Run `npm install` and `npm start` on Node 20.19 or newer. The service runs on
127.0.0.1:3001 and implements the sprint contract in mock mode. Calls are simulated.
Text intake replaces pending mock intake for the same ID. Briefings deduplicate by booking ID.
Live Bolna calls require a provider adapter and authorized test destinations.
