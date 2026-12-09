# Superbug

**Half a million bacteria evolving antibiotic resistance, live, on your GPU.**

A from-scratch WebGPU recreation of Harvard's [MEGA-plate experiment](https://www.science.org/doi/10.1126/science.aag0822) (Baym et al., *Science* 2016): bacteria spread across a long plate striped with antibiotic at 0×, 1×, 10×, 100× and 1000× the lethal dose — and evolve their way through every stripe.

**▶ Live: https://ps12007.github.io/superbug/** (Chrome / Edge desktop, WebGPU)

Nothing about resistance is scripted. Every cell is an individual rod-shaped agent that swims, eats, grows, divides, mutates and dies; resistance appears only because rare mutants survive where their parents can't.

## How it works

Everything runs in WebGPU compute shaders — no libraries, no build step.

| Pass | What it does |
|---|---|
| `binCells` | spatial hash: cells bucketed into a 5×5 µm grid with atomics |
| `forces` | rod–rod contact mechanics (closest points between capsules → overlap force + torque) |
| `life` | run-and-tumble swimming with chemotaxis up the food gradient, Monod growth, drug killing |
| `divide` | cells split at full length; daughters inherit the genome, with rare mutations; free-list slot allocation |
| `field` | nutrient diffusion + consumption (atomic accumulation per texel) |

**Genetics model.** Each resistance mutation multiplies a cell's tolerance by √10 (two steps per 10× band) but costs growth rate; rarer compensatory mutations claw some of that cost back. A cell dies with a rate proportional to how far the local dose exceeds its tolerance, and grows slower under sub-lethal doses. Each resistance mutation founds a new lineage, logged on the GPU so you can click any cell and trace its ancestry.

## Controls

| | |
|---|---|
| Scroll / drag | zoom / pan |
| `1`–`6` | look, paint antibiotic, wash, add food, drop bacteria, scalpel |
| `Space` | pause |
| `R` | restart · `H` hide UI · `F` fit |

## Run locally

```
python -m http.server 5180
# open http://localhost:5180
```
