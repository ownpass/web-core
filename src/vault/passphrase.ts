import { EFF_WORDS } from './effWords.ts';

/**
 * Passwords made of words. `bits` counts the choices the generator really made. The character-based `strength()`
 * would rate these far too high, because an attacker guesses whole words, not letters.
 */
export interface Passphrase {
    text: string;
    bits: number;
}

export interface WordOptions {
    words: number;
    separator: string;
    capitalize: boolean;
    number: boolean;
}

/** A secure random number from 0 up to `count`. Values that would favour some numbers are thrown away. */
function below(count: number): number {
    const value = new Uint32Array(1);
    const limit = 2 ** 32 - (2 ** 32 % count);
    do {
        globalThis.crypto.getRandomValues(value);
    } while ((value[0] ?? 0) >= limit);

    return (value[0] ?? 0) % count;
}

const pick = (list: readonly string[]): string => list[below(list.length)] ?? '';
const capital = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1);

/** Random words from the EFF list, optionally with one digit behind one of them. */
export function wordPassphrase(options: WordOptions): Passphrase {
    const words = Array.from({ length: options.words }, () => pick(EFF_WORDS)).map((w) => (options.capitalize ? capital(w) : w));
    let bits = options.words * Math.log2(EFF_WORDS.length);

    if (options.number) {
        const at = below(words.length);
        words[at] += String(below(10));
        bits += Math.log2(10 * words.length);
    }

    return { text: words.join(options.separator), bits };
}

// Duplicates would make `bits` too high, so each list goes through a Set.
const list = (words: string): string[] => [...new Set(words.trim().split(/\s+/))];

const ADJECTIVES = list(`
    able agile airy amber ancient angry arctic autumn awake bald bashful beige bitter black blank blind blue blunt bold bouncy
    brave brief bright brisk broad bronze brown bumpy busy calm candid careful cheap cheerful chilly chubby civil clean clever cloudy
    clumsy coastal cold cosmic cosy crafty crazy creamy crimson crisp cruel curious curly daily damp dapper dark dear deep dense
    dim dizzy dreamy dry dull dusty eager early earnest easy elder empty equal exact faint fair famous fancy fast fat
    fearless fierce fine firm flat fluffy foggy fond foolish formal fragile free fresh friendly frosty frozen funny furry fuzzy gentle
    giant giddy glad gloomy glossy golden good graceful grand grateful gray great green grim grumpy hairy handy happy hardy harsh
    hasty heavy hidden hollow honest humble hungry icy idle jolly joyful juicy jumpy keen kind large lazy leafy lean light
    little lively lonely long loose loud loyal lucky lumpy lunar magic mellow merry mighty mild misty modern modest muddy narrow
    neat nervous new nimble noble noisy odd old orange pale patient perky pink plain plump polite poor proud purple quick
    quiet rapid rare raw red rich rigid ripe rocky rosy rough round royal rude rusty sad salty sandy scarlet shaggy
    shallow sharp shiny short shy silent silky silly silver simple skinny sleepy slim slow small smart smooth snowy soft solar
    solid sour spicy spotted square steady steep stern sticky stormy strange striped strong sturdy subtle sunny sweet swift tall tame
    tart tender thick thin thirsty tidy tiny tired tough tranquil tricky true ugly vague vast velvet violet vivid wandering warm
    wary weak wealthy weary wet white wicked wide wild windy wise witty wobbly wooden woolly yellow young zany zealous zesty`);

const NOUNS = list(`
    acorns actors anchors ants apples aprons arrows artists badgers bakers balloons bananas banjos barrels baskets bats beans bears beavers beds
    beetles bells benches berries bikes birds biscuits bishops bison blankets boats bolts books boots bottles bowls boxes branches bricks bridges
    brooms brushes buckets buffalos bulbs buses butlers buttons cabins cacti cakes camels cameras candles canoes captains carpets carrots carts castles
    cats caves cellos chairs chefs cherries chimneys clams clocks clouds clowns coats cobras coins combs comets cooks corks cousins cows
    crabs cranes crayons crickets crowns cubes cups curtains cushions daisies dancers deer desks dice dishes doctors dogs dolls dolphins donkeys
    doors doves dragons drums ducks dwarfs eagles eels eggs elbows elves engines envelopes falcons farmers feathers fences ferries fiddles figs
    fishes flags flames flasks flutes forks fossils foxes frogs gardens gates geckos geese giants gifts giraffes gloves goats goblins gophers
    grapes guards guitars gulls hammers hamsters harps hats hawks hedgehogs helmets hens herons hills hippos hives hooks horns horses houses
    iguanas inkwells islands jackets jaguars jars jellies jesters jewels judges jugs kettles keys kings kites kittens kiwis knights knots koalas
    ladders ladles lakes lambs lamps lanterns lemons lemurs lenses letters lilies limes lions lizards llamas lobsters locks logs lutes magnets
    maps marbles masks mayors medals melons mice mirrors mittens moles monkeys moons moose moths mountains mugs mules mushrooms nails needles
    nests newts noodles notebooks nurses oaks oars onions orchids ostriches otters ovens owls oxen paddles painters pandas parrots peaches pears`);

const VERBS = list(`
    admire adopt answer arrange assemble bake balance bend bite borrow bounce braid brew bring brush build bury buy carry carve
    catch chase cheer chew choose clean climb collect color comb cook copy count cover crack crush cut decorate deliver design
    dig drag draw dress drop dry dust eat examine fetch fill find fix flip fold follow forget gather give glue
    grab greet grill grind guard guess guide hang hatch hide hoist hold hug hunt imitate inspect invent invite juggle keep
    kick kiss knit label lend lift light like load lock love mail make mark measure melt mend mix move name
    notice nudge offer open order pack paint patch peel photograph pick pinch plant polish pour praise press print protect pull
    push raise read repair rescue return ride rinse roast roll rub salute save scare scrub seal search sell send sew
    shake shape share sharpen shelve show sketch slice smell sort spill spin splash stack stamp steal stir store study swap`);

const ADVERBS = list(`
    angrily anxiously awkwardly badly bashfully boldly bravely briefly brightly briskly busily calmly carefully cheerfully cleverly clumsily coldly daily daintily deftly
    eagerly easily evenly faithfully fiercely fondly foolishly freely gently gladly gracefully greedily happily hastily honestly hourly humbly hungrily idly jointly
    joyfully keenly kindly lazily lightly loudly loyally madly meekly merrily mildly neatly nervously nicely nightly noisily oddly openly patiently politely
    poorly promptly proudly quickly quietly rapidly rarely rashly roughly rudely sadly safely secretly shakily sharply shyly silently sleepily slowly softly`);

const clause = (): { words: string[]; bits: number } => {
    const count = (): string => String(2 + below(98));
    const words = [count(), pick(ADJECTIVES), pick(NOUNS), pick(VERBS), count(), pick(ADJECTIVES), pick(NOUNS), pick(ADVERBS)];
    const bits = 2 * (Math.log2(98) + Math.log2(ADJECTIVES.length) + Math.log2(NOUNS.length)) + Math.log2(VERBS.length) + Math.log2(ADVERBS.length);

    return { words, bits };
};

/** Nonsense that reads as a sentence, such as "14 brave otters paint 3 wooden lanterns calmly." */
export function sentencePassphrase(sentences: number): Passphrase {
    const clauses = Array.from({ length: sentences }, clause);

    return { text: clauses.map((c) => `${c.words.join(' ')}.`).join(' '), bits: clauses.reduce((sum, c) => sum + c.bits, 0) };
}
