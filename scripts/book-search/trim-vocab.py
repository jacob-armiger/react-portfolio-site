"""Keeps only the word pieces a book search is likely to need, which shrinks the model by about two thirds.

python trim-vocab.py <model.safetensors> <vocab.txt> <books.json> <searches.ids.jsonl> <out folder> [size]
"""

import json
import re
import sys
from pathlib import Path

import torch
from safetensors.torch import load_file, save_file

SPECIAL = ["[PAD]", "[UNK]", "[CLS]", "[SEP]"]
EMBEDDINGS = "bert.embeddings.word_embeddings.weight"


def main():
    model, vocab_path, books_path, searches_path, out = sys.argv[1:6]
    size = int(sys.argv[6]) if len(sys.argv) > 6 else 8000
    vocab = Path(vocab_path).read_text().rstrip("\n").split("\n")
    ids = {piece: i for i, piece in enumerate(vocab)}

    books = json.loads(Path(books_path).read_text())
    text = " ".join(book[field] for book in books for field in ("Title", "Author", "My Review")).lower()

    keep = {ids[piece] for piece in SPECIAL}
    # Every single character stays, so any word can still be spelled out.
    keep |= {i for i, piece in enumerate(vocab) if re.fullmatch(r"(##)?[!-~]", piece)}
    keep |= {ids[word] for word in re.findall(r"[a-z]+|\d+", text) if word in ids}
    for line in Path(searches_path).read_text().splitlines():
        keep.update(json.loads(line)["ids"])
    # The list runs from most to least common, so fill up from the top.
    for i, piece in enumerate(vocab):
        if len(keep) >= size:
            break
        if re.fullmatch(r"(##)?[a-z0-9]+", piece):
            keep.add(i)

    kept = sorted(keep)
    weights = load_file(model)
    weights[EMBEDDINGS] = weights[EMBEDDINGS][torch.tensor(kept)].contiguous()
    folder = Path(out)
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "vocab.txt").write_text("\n".join(vocab[i] for i in kept) + "\n")
    save_file({name: tensor for name, tensor in weights.items() if name.startswith("bert.")}, folder / "model.safetensors")
    print(f"kept {len(kept)} of {len(vocab)} pieces")


if __name__ == "__main__":
    main()
