import type { Label, LabeledWord } from "./labels.ts";
import { createTokenizer } from "./tokenizer.ts";

export interface BookModel {
    label(text: string): LabeledWord[];
}

/** One row per output, plus a bias for each. */
interface Dense {
    weight: Float32Array;
    bias: Float32Array;
}

interface LayerNorm {
    weight: Float32Array;
    bias: Float32Array;
}

interface Layer {
    query: Dense;
    key: Dense;
    value: Dense;
    attentionOutput: Dense;
    attentionNorm: LayerNorm;
    intermediate: Dense;
    output: Dense;
    outputNorm: LayerNorm;
}

export interface Network {
    labels: Label[];
    vocab: string[];
    maxPieces: number;
    heads: number;
    words: Matrix;
    positions: Matrix;
    tokenType: Matrix;
    embeddingNorm: LayerNorm;
    layers: Layer[];
    classifier: Dense;
}

interface TensorInfo {
    type: "int8" | "float32";
    shape: number[];
    offset: number;
    scales?: number;
}

interface Header {
    config: { layers: number; heads: number; maxPieces: number };
    labels: Label[];
    tensors: Record<string, TensorInfo>;
    vocab: { offset: number; length: number };
}

const MAGIC = "BKS1";
const LAYER_NORM_EPS = 1e-12;

/** Stays in its stored type; rows are expanded to floats when they are asked for. */
class Matrix {
    readonly rows: number;
    readonly columns: number;
    private readonly values: Int8Array | Float32Array;
    private readonly scales: Float32Array | null;

    constructor(rows: number, columns: number, values: Int8Array | Float32Array, scales: Float32Array | null) {
        this.rows = rows;
        this.columns = columns;
        this.values = values;
        this.scales = scales;
    }

    addRow(row: number, target: Float32Array): void {
        const scale = this.scales ? this.scales[row] : 1;
        const start = row * this.columns;
        for (let i = 0; i < this.columns; i++) target[i] += this.values[start + i] * scale;
    }

    toFloat32(): Float32Array {
        const result = new Float32Array(this.rows * this.columns);
        for (let row = 0; row < this.rows; row++) {
            this.addRow(row, result.subarray(row * this.columns, (row + 1) * this.columns));
        }
        return result;
    }
}

/** Reads the file written by scripts/book-search/export-model.mjs. */
export function readNetwork(buffer: ArrayBuffer): Network {
    const decoder = new TextDecoder();
    if (buffer.byteLength < 8 || decoder.decode(new Uint8Array(buffer, 0, 4)) !== MAGIC) {
        throw new Error("Not a book search model");
    }
    const headerLength = new DataView(buffer).getUint32(4, true);
    const header: Header = JSON.parse(decoder.decode(new Uint8Array(buffer, 8, headerLength)));
    const dataStart = 8 + headerLength;

    const info = (name: string): TensorInfo => {
        const tensor = header.tensors[name];
        if (!tensor) throw new Error(`The model has no ${name}`);
        return tensor;
    };
    const floats = (offset: number, length: number) => new Float32Array(buffer, dataStart + offset, length);
    const vector = (name: string) => floats(info(name).offset, info(name).shape[0]);
    const matrix = (name: string) => {
        const { type, shape, offset, scales } = info(name);
        const [rows, columns] = shape;
        if (type === "float32") return new Matrix(rows, columns, floats(offset, rows * columns), null);
        const values = new Int8Array(buffer, dataStart + offset, rows * columns);
        return new Matrix(rows, columns, values, floats(scales!, rows));
    };
    const dense = (name: string): Dense => ({
        weight: matrix(`${name}.weight`).toFloat32(),
        bias: vector(`${name}.bias`),
    });
    const norm = (name: string): LayerNorm => ({ weight: vector(`${name}.weight`), bias: vector(`${name}.bias`) });

    const layers = Array.from({ length: header.config.layers }, (_, index): Layer => {
        const layer = `bert.encoder.layer.${index}`;
        return {
            query: dense(`${layer}.attention.self.query`),
            key: dense(`${layer}.attention.self.key`),
            value: dense(`${layer}.attention.self.value`),
            attentionOutput: dense(`${layer}.attention.output.dense`),
            attentionNorm: norm(`${layer}.attention.output.LayerNorm`),
            intermediate: dense(`${layer}.intermediate.dense`),
            output: dense(`${layer}.output.dense`),
            outputNorm: norm(`${layer}.output.LayerNorm`),
        };
    });

    const { offset, length } = header.vocab;
    return {
        labels: header.labels,
        vocab: decoder.decode(new Uint8Array(buffer, dataStart + offset, length)).split("\n"),
        maxPieces: header.config.maxPieces,
        heads: header.config.heads,
        words: matrix("bert.embeddings.word_embeddings.weight"),
        positions: matrix("bert.embeddings.position_embeddings.weight"),
        tokenType: matrix("bert.embeddings.token_type_embeddings.weight"),
        embeddingNorm: norm("bert.embeddings.LayerNorm"),
        layers,
        classifier: dense("classifier"),
    };
}

/** Applies the layer to every row of `input`. */
function applyDense(input: Float32Array, { weight, bias }: Dense): Float32Array {
    const outputs = bias.length;
    const inputs = weight.length / outputs;
    const rows = input.length / inputs;
    const result = new Float32Array(rows * outputs);
    for (let row = 0; row < rows; row++) {
        for (let output = 0; output < outputs; output++) {
            result[row * outputs + output] =
                bias[output] + dot(input, row * inputs, weight, output * inputs, inputs);
        }
    }
    return result;
}

function dot(a: Float32Array, aStart: number, b: Float32Array, bStart: number, length: number): number {
    let sum = 0;
    for (let i = 0; i < length; i++) sum += a[aStart + i] * b[bStart + i];
    return sum;
}

function applyNorm(values: Float32Array, { weight, bias }: LayerNorm): void {
    const size = weight.length;
    for (let start = 0; start < values.length; start += size) {
        let mean = 0;
        for (let i = 0; i < size; i++) mean += values[start + i];
        mean /= size;
        let variance = 0;
        for (let i = 0; i < size; i++) variance += (values[start + i] - mean) ** 2;
        const deviation = Math.sqrt(variance / size + LAYER_NORM_EPS);
        for (let i = 0; i < size; i++) {
            values[start + i] = ((values[start + i] - mean) / deviation) * weight[i] + bias[i];
        }
    }
}

function add(target: Float32Array, other: Float32Array): void {
    for (let i = 0; i < target.length; i++) target[i] += other[i];
}

function softmax(values: Float32Array): void {
    const largest = Math.max(...values);
    let total = 0;
    for (let i = 0; i < values.length; i++) total += values[i] = Math.exp(values[i] - largest);
    for (let i = 0; i < values.length; i++) values[i] /= total;
}

// Abramowitz and Stegun 7.1.26, off by at most 1.5e-7.
function erf(x: number): number {
    const t = 1 / (1 + 0.3275911 * Math.abs(x));
    const series = ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t;
    return Math.sign(x) * (1 - series * Math.exp(-x * x));
}

function applyGelu(values: Float32Array): void {
    for (let i = 0; i < values.length; i++) values[i] *= 0.5 * (1 + erf(values[i] * Math.SQRT1_2));
}

function attend(hidden: Float32Array, layer: Layer, heads: number): Float32Array {
    const size = layer.query.bias.length;
    const headSize = size / heads;
    const pieces = hidden.length / size;
    const query = applyDense(hidden, layer.query);
    const key = applyDense(hidden, layer.key);
    const value = applyDense(hidden, layer.value);
    const mixed = new Float32Array(hidden.length);
    const weights = new Float32Array(pieces);

    for (let head = 0; head < heads; head++) {
        for (let to = 0; to < pieces; to++) {
            const target = to * size + head * headSize;
            for (let from = 0; from < pieces; from++) {
                const source = from * size + head * headSize;
                weights[from] = dot(query, target, key, source, headSize) / Math.sqrt(headSize);
            }
            softmax(weights);
            for (let from = 0; from < pieces; from++) {
                const source = from * size + head * headSize;
                for (let i = 0; i < headSize; i++) mixed[target + i] += weights[from] * value[source + i];
            }
        }
    }
    return applyDense(mixed, layer.attentionOutput);
}

function embed(network: Network, ids: number[]): Float32Array {
    const size = network.words.columns;
    const hidden = new Float32Array(ids.length * size);
    ids.forEach((id, position) => {
        const row = hidden.subarray(position * size, (position + 1) * size);
        network.words.addRow(id, row);
        network.positions.addRow(position, row);
        network.tokenType.addRow(0, row);
    });
    applyNorm(hidden, network.embeddingNorm);
    return hidden;
}

/** Returns BERT's last hidden state, one row per id. */
export function runEncoder(network: Network, ids: number[]): Float32Array {
    const hidden = embed(network, ids);
    for (const layer of network.layers) {
        add(hidden, attend(hidden, layer, network.heads));
        applyNorm(hidden, layer.attentionNorm);

        const inner = applyDense(hidden, layer.intermediate);
        applyGelu(inner);
        add(hidden, applyDense(inner, layer.output));
        applyNorm(hidden, layer.outputNorm);
    }
    return hidden;
}

export function parseModel(buffer: ArrayBuffer): BookModel {
    const network = readNetwork(buffer);
    const tokenizer = createTokenizer(network.vocab);
    const size = network.words.columns;

    return {
        label(text) {
            const { ids, words } = tokenizer.encode(text);
            if (words.length === 0) return [];

            const separator = ids[ids.length - 1];
            const kept = ids.length > network.maxPieces ? [...ids.slice(0, network.maxPieces - 1), separator] : ids;
            const hidden = runEncoder(network, kept);

            return words.map(({ word, start, end, piece }) => {
                if (piece >= kept.length - 1) return { word, start, end, label: "O", score: 0 };
                const scores = applyDense(hidden.subarray(piece * size, (piece + 1) * size), network.classifier);
                softmax(scores);
                const best = scores.indexOf(Math.max(...scores));
                return { word, start, end, label: network.labels[best], score: scores[best] };
            });
        },
    };
}

export async function loadModel(url: string): Promise<BookModel> {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Could not load the search model: ${response.status}`);
    return parseModel(await response.arrayBuffer());
}
