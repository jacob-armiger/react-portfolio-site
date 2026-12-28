# Book search model

`public/models/book-search.bin` labels each word of a search on the books page ("5 star" is a rating, "hemingway" an author). `src/utils/bookSearch/` runs it in the browser and turns the labels into filters.

It is a fine-tuned, trimmed and quantized version of Google's [BERT-tiny](https://huggingface.co/google/bert_uncased_L-2_H-128_A-2), licensed under the [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0).

## Retraining

Needed for new kinds of searches or rating words, not for new books. Needs Python with `torch`, `numpy` and `safetensors`, plus BERT-tiny's `model.safetensors` and `vocab.txt`.

1. `generate-searches.mjs` writes the training and validation searches from `data/`.
2. `encode-searches.mjs` encodes both with the full vocabulary.
3. `trim-vocab.py` keeps the word pieces that are used.
4. `encode-searches.mjs` encodes both again with the trimmed vocabulary.
5. `train.py` trains the model (12 epochs, about 2 minutes).
6. `export-model.mjs` packs it into `book-search.bin`.
7. `test-search.mjs` scores it on `data/test-searches.jsonl` and `data/final-searches.jsonl`.
