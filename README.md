# Bhaav

Voice-first spare-part sourcing for MSME factory maintenance heads in India.
Say what broke ("Line 2 ki motor ka bearing gaya, SKF 6205 2RS chahiye, do piece, aaj hi"),
and Bhaav calls your own nearby dealers in parallel, compares stock, price and ETA,
and sends a WhatsApp purchase order to the one you approve.

> Work in progress (hackathon build).

## Run

```bash
docker compose up --build
```

Open http://localhost:3000. No keys or `.env` needed: it starts in **DEMO** mode with
simulated dealers, clearly labelled "Simulated".

Without Docker (Node 22.13+):

```bash
npm install
npm start
```

## Configuration

See [`.env.example`](.env.example). Every variable is optional.

## Test

```bash
npm test
```

## License

All rights reserved. See [LICENSE](LICENSE).
