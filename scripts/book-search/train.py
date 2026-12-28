"""Fine-tunes BERT-tiny to label the words of a book search.

python train.py <model.safetensors> <train.jsonl> <valid.jsonl> <out.safetensors> [epochs] [seed]
Inputs come from encode-searches.mjs.
"""

import copy
import json
import math
import random
import sys
import time

import torch
from safetensors.torch import load_file, save_file
from torch import nn
from torch.nn import functional as F

LABEL_COUNT = 16
WIDTH, HEADS, LAYERS = 128, 2, 2
BATCH = 64
IGNORE = -100


class Layer(nn.Module):
    def __init__(self):
        super().__init__()
        self.query, self.key, self.value = (nn.Linear(WIDTH, WIDTH) for _ in range(3))
        self.attention_out = nn.Linear(WIDTH, WIDTH)
        self.attention_norm = nn.LayerNorm(WIDTH, eps=1e-12)
        self.widen = nn.Linear(WIDTH, 4 * WIDTH)
        self.narrow = nn.Linear(4 * WIDTH, WIDTH)
        self.output_norm = nn.LayerNorm(WIDTH, eps=1e-12)
        self.dropout = nn.Dropout(0.1)

    def forward(self, x, mask):
        def split(t):
            return t.view(*t.shape[:2], HEADS, WIDTH // HEADS).transpose(1, 2)

        q, k, v = split(self.query(x)), split(self.key(x)), split(self.value(x))
        attended = F.scaled_dot_product_attention(q, k, v, attn_mask=mask, dropout_p=0.1 if self.training else 0.0)
        attended = attended.transpose(1, 2).reshape(x.shape)
        x = self.attention_norm(x + self.dropout(self.attention_out(attended)))
        return self.output_norm(x + self.dropout(self.narrow(F.gelu(self.widen(x)))))


class Labeler(nn.Module):
    def __init__(self, vocab_size):
        super().__init__()
        self.words = nn.Embedding(vocab_size, WIDTH)
        self.positions = nn.Embedding(512, WIDTH)
        self.types = nn.Embedding(2, WIDTH)
        self.norm = nn.LayerNorm(WIDTH, eps=1e-12)
        self.dropout = nn.Dropout(0.1)
        self.layers = nn.ModuleList(Layer() for _ in range(LAYERS))
        self.classifier = nn.Linear(WIDTH, LABEL_COUNT)

    def forward(self, ids):
        x = self.words(ids) + self.positions.weight[: ids.shape[1]] + self.types.weight[0]
        x = self.dropout(self.norm(x))
        mask = (ids != 0)[:, None, None, :]
        for layer in self.layers:
            x = layer(x, mask)
        return self.classifier(self.dropout(x))


def bert_names():
    """Our parameter names -> the names in Google's file."""
    names = {
        "words.weight": "bert.embeddings.word_embeddings.weight",
        "positions.weight": "bert.embeddings.position_embeddings.weight",
        "types.weight": "bert.embeddings.token_type_embeddings.weight",
    }
    for kind in ("weight", "bias"):
        names[f"norm.{kind}"] = f"bert.embeddings.LayerNorm.{kind}"
        for i in range(LAYERS):
            ours, theirs = f"layers.{i}.", f"bert.encoder.layer.{i}."
            for part in ("query", "key", "value"):
                names[f"{ours}{part}.{kind}"] = f"{theirs}attention.self.{part}.{kind}"
            names[f"{ours}attention_out.{kind}"] = f"{theirs}attention.output.dense.{kind}"
            names[f"{ours}attention_norm.{kind}"] = f"{theirs}attention.output.LayerNorm.{kind}"
            names[f"{ours}widen.{kind}"] = f"{theirs}intermediate.dense.{kind}"
            names[f"{ours}narrow.{kind}"] = f"{theirs}output.dense.{kind}"
            names[f"{ours}output_norm.{kind}"] = f"{theirs}output.LayerNorm.{kind}"
    return names


def read(path):
    with open(path) as lines:
        return [json.loads(line) for line in lines]


def batches(searches, shuffle):
    if shuffle:
        random.shuffle(searches)
    for at in range(0, len(searches), BATCH):
        group = searches[at : at + BATCH]
        length = max(len(s["ids"]) for s in group)
        ids = torch.zeros(len(group), length, dtype=torch.long)
        labels = torch.full((len(group), length), IGNORE)
        for row, search in enumerate(group):
            ids[row, : len(search["ids"])] = torch.tensor(search["ids"])
            labels[row, search["pieces"]] = torch.tensor(search["labels"])
        yield ids, labels


def score(model, searches):
    model.eval()
    loss = words = right = whole = 0
    with torch.no_grad():
        for ids, labels in batches(searches, shuffle=False):
            logits = model(ids)
            counted = labels != IGNORE
            loss += F.cross_entropy(logits[counted], labels[counted], reduction="sum").item()
            correct = (logits.argmax(-1) == labels) | ~counted
            words += counted.sum().item()
            right += (correct & counted).sum().item()
            whole += correct.all(1).sum().item()
    return loss / words, right / words, whole / len(searches)


def main():
    base, train_path, valid_path, out = sys.argv[1:5]
    epochs = int(sys.argv[5]) if len(sys.argv) > 5 else 10
    seed = int(sys.argv[6]) if len(sys.argv) > 6 else 1
    random.seed(seed)
    torch.manual_seed(seed)
    torch.set_num_threads(2)

    weights = load_file(base)
    names = bert_names()
    model = Labeler(weights[names["words.weight"]].shape[0])
    missing = model.load_state_dict({ours: weights[theirs] for ours, theirs in names.items()}, strict=False)
    assert set(missing.missing_keys) == {"classifier.weight", "classifier.bias"}, missing

    train, valid = read(train_path), read(valid_path)
    steps = epochs * math.ceil(len(train) / BATCH)
    warmup = steps // 20
    optimizer = torch.optim.AdamW(model.parameters(), lr=1e-3, weight_decay=0.01)
    schedule = torch.optim.lr_scheduler.LambdaLR(
        optimizer, lambda step: min((step + 1) / (warmup + 1), (steps - step) / (steps - warmup))
    )

    best, best_whole = None, -1
    started = time.time()
    for epoch in range(1, epochs + 1):
        model.train()
        for ids, labels in batches(train, shuffle=True):
            loss = F.cross_entropy(model(ids).flatten(0, 1), labels.flatten(), ignore_index=IGNORE)
            optimizer.zero_grad()
            loss.backward()
            nn.utils.clip_grad_norm_(model.parameters(), 1.0)
            optimizer.step()
            schedule.step()
        valid_loss, words, whole = score(model, valid)
        print(f"epoch {epoch}: loss {valid_loss:.4f}, words {words:.2%}, whole searches {whole:.2%}, {time.time() - started:.0f}s", flush=True)
        # Loss bottoms out long before the answers stop improving, so go by the answers.
        if whole >= best_whole:
            best, best_whole = copy.deepcopy(model.state_dict()), whole

    names |= {"classifier.weight": "classifier.weight", "classifier.bias": "classifier.bias"}
    save_file({theirs: best[ours].contiguous() for ours, theirs in names.items()}, out)


if __name__ == "__main__":
    main()
