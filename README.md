# Tiny Tapeout FPGA flasher

Put a Tiny Tapeout project on the Tiny Tapeout FPGA board from your browser.

https://flash.mcdonaghcorp.com

1. Paste the GitHub link of your project. Its GDS has to pass and its FPGA action has to have run.
2. Plug in the board and press Connect. This needs Chrome or Edge on a computer.
3. Press Load.

## Running it

Needs Docker and a GitHub token with read access to public repos.

```
echo "GITHUB_TOKEN=..." > .env
./dev install
./dev run dev
```

Then open http://localhost:5173. See [docs/deploy.md](docs/deploy.md) for putting it online, and [docs/box.md](docs/box.md) for a board on a Raspberry Pi that people use from their phones.

## AI Usage

This project uses AI heavily. Thomas McDonagh came up with the idea and decided what it should do. Claude wrote the code, the tests and the documentation: Opus 5.5 built the flasher and the Raspberry Pi box, and Opus 5.6 added the example menu.

## License

Apache 2.0
