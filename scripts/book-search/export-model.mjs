// Usage: node export-model.mjs <model.safetensors> <vocab.txt> <out.bin> [--float32]
// Packs a trained BERT word labeler into the one file that src/utils/bookSearch/model.ts reads.
import { readFileSync, writeFileSync } from "node:fs";
import { LABELS } from "../../src/utils/bookSearch/labels.ts";

const MAGIC = "BKS1";
const MAX_PIECES = 64;
const HEAD_SIZE = 64;

const args = process.argv.slice(2);
const keepFloat32 = args.includes("--float32");
const [weightsPath, vocabPath, outPath] = args.filter((arg) => !arg.startsWith("--"));
if (!outPath) {
    console.error("Usage: node export-model.mjs <model.safetensors> <vocab.txt> <out.bin> [--float32]");
    process.exit(1);
}

function readSafetensors(path) {
    const file = readFileSync(path);
    const headerLength = Number(file.readBigUInt64LE(0));
    const dataStart = 8 + headerLength;
    const { __metadata__, ...entries } = JSON.parse(file.subarray(8, dataStart).toString("utf8"));

    const tensors = new Map();
    for (const [name, { dtype, shape, data_offsets }] of Object.entries(entries)) {
        if (dtype !== "F32") throw new Error(`${name} is ${dtype}, expected F32`);
        const [start, end] = data_offsets.map((offset) => dataStart + offset);
        // Copied because Float32Array needs 4-byte alignment, which the file does not promise.
        tensors.set(name, { shape, values: new Float32Array(new Uint8Array(file.subarray(start, end)).buffer) });
    }
    return tensors;
}

function firstRows({ shape: [rows, columns], values }, count) {
    const kept = Math.min(rows, count);
    return { shape: [kept, columns], values: values.slice(0, kept * columns) };
}

function selectTensors(source) {
    const selected = new Map();
    for (const [name, tensor] of source) {
        if (name === "bert.embeddings.position_embeddings.weight") selected.set(name, firstRows(tensor, MAX_PIECES));
        else if (name === "bert.embeddings.token_type_embeddings.weight") selected.set(name, firstRows(tensor, 1));
        else if (/^bert\.(embeddings|encoder)\./.test(name) && !name.endsWith("position_ids")) selected.set(name, tensor);
    }

    const hidden = source.get("bert.embeddings.word_embeddings.weight").shape[1];
    const classifierShapes = { "classifier.weight": [LABELS.length, hidden], "classifier.bias": [LABELS.length] };
    for (const [name, shape] of Object.entries(classifierShapes)) {
        const tensor = source.get(name);
        if (!tensor) {
            console.warn(`WARNING: ${name} is missing. Filling it with zeros: this model is UNTRAINED and its labels mean nothing.`);
        } else if (String(tensor.shape) !== String(shape)) {
            throw new Error(`${name} is [${tensor.shape}], expected [${shape}]`);
        }
        selected.set(name, tensor ?? { shape, values: new Float32Array(shape.reduce((a, b) => a * b)) });
    }
    return selected;
}

function quantizeRows({ shape: [rows, columns], values }) {
    const scales = new Float32Array(rows);
    const quantized = new Int8Array(rows * columns);
    for (let row = 0; row < rows; row++) {
        const start = row * columns;
        const largest = values.subarray(start, start + columns).reduce((max, value) => Math.max(max, Math.abs(value)), 0);
        scales[row] = largest / 127 || 1;
        for (let i = start; i < start + columns; i++) quantized[i] = Math.round(values[i] / scales[row]);
    }
    return { scales, quantized };
}

const chunks = [];
let dataLength = 0;

/** Returns the chunk's offset from the start of the data, which is always a multiple of 4. */
function addChunk(array) {
    const bytes = Buffer.from(array.buffer, array.byteOffset, array.byteLength);
    const padding = Buffer.alloc(-bytes.length & 3);
    const offset = dataLength;
    chunks.push(bytes, padding);
    dataLength += bytes.length + padding.length;
    return offset;
}

const tensors = selectTensors(readSafetensors(weightsPath));
const vocab = readFileSync(vocabPath, "utf8").replace(/\r?\n$/, "").split(/\r?\n/);
const [vocabSize, hidden] = tensors.get("bert.embeddings.word_embeddings.weight").shape;
if (vocab.length !== vocabSize) throw new Error(`${vocab.length} vocabulary lines for ${vocabSize} word embeddings`);

const header = {
    config: {
        layers: [...tensors.keys()].filter((name) => name.endsWith("attention.self.query.weight")).length,
        heads: hidden / HEAD_SIZE,
        maxPieces: tensors.get("bert.embeddings.position_embeddings.weight").shape[0],
    },
    labels: LABELS,
    tensors: {},
};

for (const [name, tensor] of tensors) {
    if (tensor.shape.length === 2 && !keepFloat32) {
        const { scales, quantized } = quantizeRows(tensor);
        header.tensors[name] = { type: "int8", shape: tensor.shape, scales: addChunk(scales), offset: addChunk(quantized) };
    } else {
        header.tensors[name] = { type: "float32", shape: tensor.shape, offset: addChunk(tensor.values) };
    }
}

const vocabBytes = Buffer.from(vocab.join("\n"));
header.vocab = { offset: addChunk(vocabBytes), length: vocabBytes.length };

const json = Buffer.from(JSON.stringify(header));
// Spaces keep the data after the header 4-byte aligned.
const paddedJson = Buffer.concat([json, Buffer.alloc(-json.length & 3, " ")]);
const prefix = Buffer.alloc(8);
prefix.write(MAGIC, "latin1");
prefix.writeUInt32LE(paddedJson.length, 4);

const file = Buffer.concat([prefix, paddedJson, ...chunks]);
writeFileSync(outPath, file);
console.log(`${outPath}: ${tensors.size} tensors, ${vocab.length} pieces, ${(file.length / 1e6).toFixed(2)} MB`);
