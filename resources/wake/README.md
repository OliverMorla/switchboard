# Wake-word model

The keyword spotter behind Settings → Voice → Wake word (src/main/wake-spotter.ts).

- Model: `sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01` by k2-fsa (trained with icefall on
  GigaSpeech XL), from https://github.com/k2-fsa/sherpa-onnx/releases/tag/kws-models. Licence: Apache 2.0
  (the model's README).
- Kept: the int8 encoder, decoder and joiner (renamed), `tokens.txt` and `bpe.model` (to spell new words).
- Archive SHA-256: f170013b4716e41b62b9bfd809687c207cef798ef9bc6534d524e17af9b6561a

Runs on this computer only, in its own process (src/main/wake-engine.ts), with the `sherpa-onnx` npm
package (WebAssembly, Apache 2.0).

File SHA-256:

```
e40ff43297abe815e8898494c17e71bba2152d9d40fa3eb803f75d0f7533329a  decoder.int8.onnx
1e721676515bcd42a186979733981213c66c80db680e1cc582dfedf3be76e678  encoder.int8.onnx
eae9da0c7e1e6c6a3f4cc42d167899c388f6c6701b94cb96320e4f55df79624c  joiner.int8.onnx
fd2ded4050a55d2b1578870ba8697d02371980217806b7558bd0a5cc60f3ba53  tokens.txt
c8a2a0129c4ab8e463164c142f82d25649661b122c8cd0b7aab5c9e80b90ad24  bpe.model
```
