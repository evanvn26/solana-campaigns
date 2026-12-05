# Program binary fixture

`unchased.so` is the compiled program, built by Solana Playground (beta.solpg.io) from
`programs/unchased/src/lib.rs` on 5 Dec 2026, with program ID
`MNC1Yztbeqqih6ytiKqqcYQnLqMbh3GSFS37659dhoE`.

- Size: 407,896 bytes
- SHA-256: `97ee9fec0f6c8241f666872c988546141c90e79f824306e38b7e009c13bef824`

It exists so `npm run test:svm` can run without a Rust toolchain. **It goes stale as soon as
`lib.rs` changes.** After changing the program, rebuild it (in Playground: Build, then
Build & Deploy → Program binary → Export; or `anchor build`, which the test picks up from
`target/deploy/unchased.so` automatically) and replace this file.
