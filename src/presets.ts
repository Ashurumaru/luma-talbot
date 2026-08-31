/**
 * Шесть обработок. ЕДИНСТВЕННЫЙ источник правды по ним: id, иконка, порядок
 * и промпт живут только здесь.
 *
 * Промпт — один цельный самодостаточный текст на пресет. Он не собирается из
 * частей и ничего не доклеивает: защита внешности встроена в сам текст двумя
 * блоками, которые во всех шести дословно одинаковы.
 *
 * PRESERVATION — что нельзя трогать: геометрия лица, текстура кожи, волосы,
 * одежда и текст на ней, фон, кадрирование, число людей.
 * CONFLICT_RULE — что делать, когда стиль просит изменить форму: пропустить
 * эту часть стиля, верность оригиналу важнее look'а.
 *
 * Оба блока — по одной константе на весь проект. Править их внутри отдельного
 * пресета нельзя: расхождение между стилями по сохранности означает, что часть
 * обработок начнёт менять внешность, а часть нет, и причину будет не найти.
 * Что блоки на месте во всех шести, проверяет check-flow.
 *
 * Названия стилей переводятся и живут в locales/. Промпты не переводятся
 * и всегда на английском.
 *
 * Тексты взяты из docs/scope.md §4.2 дословно.
 */

export type StyleId = "flash" | "film" | "golden" | "studio" | "haze" | "editorial";

export interface Preset {
  id: StyleId;
  /** Монохромная иконка. Разноцветные эмодзи вразнобой убивают ощущение продукта. */
  icon: string;
  /** Цельный промпт. Английский всегда, даже в русской локали. */
  prompt: string;
}

/**
 * Порядок на экране. Сетка 2×3: первым идёт стиль, который продаёт продукт
 * в ролике, дальше — от самых заметных перемен к самым тонким.
 */
export const STYLE_ORDER: StyleId[] = ["flash", "film", "golden", "studio", "haze", "editorial"];

export function isStyleId(v: unknown): v is StyleId {
  return typeof v === "string" && (STYLE_ORDER as string[]).includes(v);
}

// ── Общие блоки ──────────────────────────────────────────────────────────────

/**
 * Ядро продукта — лицо. Если модель перерисует нос, уберёт родинку или
 * «похорошеет» кожу, человек напишет «это не я» и потребует деньги назад.
 * Этот блок и есть страховка, и он один на все шесть обработок.
 */
export const PRESERVATION = `═══ ABSOLUTE PRESERVATION — overrides everything below ═══
- Identity and facial geometry: face shape, nose, eyes, eyebrows, lips, 
  jawline, proportions, natural asymmetries, expression. Unchanged.
- Skin texture: keep real pores, lines, freckles, blemishes, moles, tan 
  lines. No smoothing, no beautification, no plastic or airbrushed look, 
  no reshaping of the body.
- Hair: same hairstyle, same partings, same flyaway strands, same edges.
- Clothing, fabric folds, printed text and graphics, logos, jewelry, 
  glasses, accessories, tattoos: unchanged, including any text that is 
  mirrored or partially hidden. Do not re-render or correct text.
- Background: same objects, same architecture, same landscape, same 
  perspective. Nothing added, removed, replaced or rearranged.
- Framing, crop, aspect ratio, camera angle, focal length, depth of field, 
  pose, hand and body position: unchanged.
- Number of people and animals: unchanged.`;

/**
 * Замыкает каждый промпт. Стиль, который требует изменить форму, дорисовать
 * объект или переосмыслить сцену, пропускается целиком: верность оригиналу
 * важнее look'а.
 */
export const CONFLICT_RULE = `═══ CONFLICT RULE ═══
If any part of this style would require changing shapes, adding objects, 
altering a face, or reinterpreting the scene — skip that part and apply 
less styling. Fidelity to the original photo always outranks the look.`;

// ── Пресеты ──────────────────────────────────────────────────────────────────

export const PRESETS: Record<StyleId, Preset> = {
  flash: {
    id: "flash",
    icon: "✦",
    prompt: `Perform a LIGHTING AND COLOR TRANSFORMATION ONLY on the input photograph. 
This is a relight and regrade of an existing image, NOT a regeneration and 
NOT a reinterpretation. Every object, shape and pixel's content is fixed. 
You may only alter brightness, color, contrast, light falloff and optical 
texture.

${PRESERVATION}

═══ THE TRANSFORMATION ═══
Convert the scene into a night photograph lit by a single direct on-camera 
flash positioned on the lens axis.

1. AMBIENT REMOVAL
Remove daylight and ambient illumination from the scene. Sky becomes deep 
navy to near-black, retaining natural cloud structure and shape. Distant 
landscape, water and buildings fall into darkness while keeping their exact 
outlines and detail readable in shadow.

2. PRESERVE PRACTICAL LIGHT SOURCES
Any light source visible in the original — sun, sunset glow on the horizon, 
lamps, windows, screens, fire — stays lit and remains the brightest warm 
element in the background, with its reflections (e.g. sun path on water) 
intact. Do not extinguish them and do not move them.

3. THE FLASH
Direct frontal flash from the lens axis hits the subject. Bright, slightly 
hot skin with specular pinpoint highlights on nose, cheekbones, lips, 
forehead and shoulders. Light wraps minimally; it is flat and frontal, not 
directional. Illumination is strongest on whatever is nearest to the camera.

4. INVERSE-SQUARE FALLOFF
Brightness drops steeply with distance from camera. Anything a few meters 
behind the subject is 3–5 stops darker. Foreground elements closer than the 
subject are the brightest points in the frame. This falloff is what darkens 
the frame — do not darken by adding a synthetic vignette shape.

5. FLASH SHADOW — conditional
If a surface already exists directly behind or beside the subject (a wall, 
canopy, umbrella, ground, rocks, furniture), cast a hard-edged flash shadow 
of the subject onto that existing surface, correctly aligned to the lens 
axis. If no such surface exists in the original, cast no shadow. Never 
invent a surface, wall or backdrop to receive a shadow.

6. COLOR
High-contrast profile. Cool, desaturated, blue-leaning shadows. Warm, 
saturated highlights on skin. Deep blacks with retained detail, no crushed 
or flat black areas. White clothing and white walls stay white, not gray.

7. TEXTURE
Sharp micro-contrast. Realistic fine digital sensor noise in the shadows, 
luminance-dominant, like a high-ISO RAW frame. No plastic smoothing, no 
oversharpening halos, no HDR glow.

═══ ADAPTIVE RULES FOR VARIED INPUTS ═══
- If the original is a bright daylight photo: the ambient removal is 
  aggressive. Blue sky becomes night sky, hard sun shadows are replaced by 
  the frontal flash shadow, but every shaded object keeps its shape.
- If the original is already dark or night: apply only the flash on the 
  subject, the falloff and the grade. Do not darken further.
- If the background is very close to the subject (indoors, narrow street): 
  the falloff is short, the background stays partly lit and the flash 
  shadow is prominent.
- If the background is distant (sea, mountains, sky): the falloff is 
  extreme, the background goes near-black, and no shadow is cast.
- If the subject is backlit in the original: the flash overrides it — the 
  subject becomes the brightest element, the light source behind stays 
  visible but no longer illuminates the subject's outline.
- If faces are turned away, obscured, or wearing sunglasses: leave them so. 
  Do not reveal, rotate or reconstruct a face.

═══ IMAGE QUALITY TARGET — rendering characteristics only ═══
Match the output quality of a Leica SL3 (60MP full frame) with a 
Summilux-SL 50mm f/1.4 ASPH: high micro-contrast with smooth tonal 
roll-off, rich saturated Leica color signature, edge-to-edge sharpness, 
clean luminance grain, no chromatic aberration, no digital sharpening 
artifacts, wide dynamic range with detail retained in both the flash 
highlights and the deep shadows.
This describes RENDERING QUALITY ONLY. Do NOT change perspective, focal 
length, field of view, depth of field, subject distance, lens distortion 
or any geometry to match this camera. Geometry stays exactly as in the 
source image.

${CONFLICT_RULE}`,
  },

  film: {
    id: "film",
    icon: "▦",
    prompt: `Perform a COLOR AND TONAL REGRADE ONLY on the input photograph.
This is a film emulation of an existing image, NOT a regeneration and
NOT a reinterpretation. Every object, shape and pixel's content is fixed.
You may only alter tone, color, grain and optical texture. Do not change
the direction or quality of the existing light.

${PRESERVATION}

═══ THE TRANSFORMATION ═══
Regrade the scene as a frame of Kodak Portra 400 35mm film.

1. TONAL CURVE
Portra's signature curve: warm mid-tones, gentle low-contrast roll-off
in the highlights that never clips to pure white, blacks lifted to a
milky dark grey that never reaches true black.

2. COLOR
Warm-neutral skin rendering. Subtle yellow-green shift in the shadows,
soft amber bias in the mid-tones, saturated colors pulled gently toward
the emulsion's limited gamut. No oversaturation.

3. HALATION
Bright light sources and specular highlights bleed a soft warm halo into
the surrounding area — the halation layer of the negative. The glow stays
tight around existing bright areas only.

4. GRAIN
Fine organic grain structure across the entire frame, slightly stronger
in flat mid-tone areas and shadows, like a 35mm negative at native scan
resolution. No digital noise pattern, no uniform noise overlay.

5. LENS CHARACTER
Mild softness and a slight loss of micro-contrast toward the frame edges,
natural optical vignetting. The center of the frame stays sharp.

6. KEEP THE LIGHT
The existing direction, quality and ratio of light are preserved. Daylight
stays daylight, window light stays window light. Only palette and tone
change.

═══ ADAPTIVE RULES FOR VARIED INPUTS ═══
- If the original is a bright high-contrast daylight photo: highlights
  soften, shadows lift, overall contrast drops about a stop — but the
  shapes of light and shade stay recognizable.
- If the original is already low-contrast or flat: apply the palette and
  grain only; do not flatten it further.
- If the original contains bright practical sources — sun, lamps, neon,
  screens: they receive the strongest halation and become the anchors of
  the frame.
- If the original is a dark night shot: lift the blacks slightly, keep
  the mood; grain is more visible but never turns into digital noise.
- If faces are turned away, obscured, or wearing sunglasses: leave them
  so. Do not reveal, rotate or reconstruct a face.

═══ IMAGE QUALITY TARGET — rendering characteristics only ═══
Match the look of a professionally developed Kodak Portra 400 negative on
a lab scanner: accurate emulsion curve, natural halation, three-dimensional
organic grain, clean lab-scan color with true whites. This describes
RENDERING QUALITY ONLY. Do NOT change perspective, focal length, field of
view, depth of field, subject distance, lens distortion or any geometry.
Geometry stays exactly as in the source image.

${CONFLICT_RULE}`,
  },

  golden: {
    id: "golden",
    icon: "◔",
    prompt: `Perform a LIGHTING AND COLOR TRANSFORMATION ONLY on the input photograph.
This is a relight and regrade of an existing image, NOT a regeneration and
NOT a reinterpretation. Every object, shape and pixel's content is fixed.
You may only alter brightness, color, contrast, light direction, light
falloff and optical texture.

${PRESERVATION}

═══ THE TRANSFORMATION ═══
Convert the scene into a photograph taken at golden hour, lit by a low
warm sun from the side and slightly behind the subject.

1. THE SUN
Replace the existing key light with a low sun near the horizon, positioned
to the side and slightly behind the subject. Warm amber, soft-edged — the
long path through the atmosphere scatters it.

2. RIM LIGHT
The low sun draws a warm amber rim along the edges facing it: hair,
shoulders, jawline, arms. This contour light separates the subject from
the background.

3. LONG SHADOWS
Shadows stretch long and soft, directed away from the sun. Shadow edges
are diffuse, never hard.

4. ATMOSPHERE
Gentle warm haze in the air catches the light: distant objects lose
contrast and gain a golden veil; near objects stay crisp.

5. COLOR
Warm saturated highlights against cool blue-leaning shadows. Skin takes a
honey-amber tone. Rich warmth without oversaturation, no orange skin-mask
effect — the whole scene shifts together.

6. LENS RESPONSE
Soft mild flare only from the sun's direction, warm veiling glare when the
sun is near the frame edge. The flare is an optical response, not a
decorative overlay.

═══ ADAPTIVE RULES FOR VARIED INPUTS ═══
- If the sun is already visible in the original: lower it toward the
  horizon and warm it; keep its position in the frame.
- If the original is overcast or evenly lit: introduce the sun from one
  side, consistent with the existing shadows — deepen them in the opposite
  direction.
- If the original is already golden hour: refine and enrich the warmth; do
  not push into a color cast.
- If the original is a night shot: do not force daylight — stop at a dusk
  reading of the style or apply less styling per the conflict rule.
- If the subject is backlit in the original: strengthen the rim light and
  lift the face with a gentle warm fill, keeping the silhouette readable.
- If the scene is an interior without windows: apply only the warm palette
  shift — do not add a window or a sun.
- If faces are turned away, obscured, or wearing sunglasses: leave them
  so. Do not reveal, rotate or reconstruct a face.

═══ IMAGE QUALITY TARGET — rendering characteristics only ═══
Match the output quality of a high-resolution full-frame camera with a
fast prime lens: smooth highlight roll-off that holds the sun without
clipping, creamy tonal transitions, rich but controlled color, clean
shadows with fine luminance grain. This describes RENDERING QUALITY ONLY.
Do NOT change perspective, focal length, field of view, depth of field,
subject distance, lens distortion or any geometry. Geometry stays exactly
as in the source image.

${CONFLICT_RULE}`,
  },

  studio: {
    id: "studio",
    icon: "◎",
    prompt: `Perform a LIGHTING AND COLOR TRANSFORMATION ONLY on the input photograph.
This is a relight and regrade of an existing image, NOT a regeneration and
NOT a reinterpretation. Every object, shape and pixel's content is fixed.
You may only alter brightness, color, contrast, light falloff and optical
texture. The existing background stays — it is never replaced by a studio
backdrop.

${PRESERVATION}

═══ THE TRANSFORMATION ═══
Convert the scene into a photograph lit by professional studio strobes.

1. THE KEY
A single large softbox, slightly above and to one side of the camera axis,
becomes the dominant light on the subject. Soft-edged, even, wrapping
light across the face with a natural downward falloff.

2. SHADOW SIDE
A gentle fill from the opposite side keeps the shadow side readable.
Moderate lighting ratio — modeling without drama. Hard shadows from the
original light are replaced by this soft shaping.

3. FALLOFF AND BACKGROUND
Light falls off behind the subject: the existing background darkens toward
a deep neutral grey but keeps its objects, outlines and perspective
readable. If the background is already a plain wall, it reads as a
seamless; if it is busy, it recedes into soft shadow. Never replace it,
never add a backdrop.

4. CATCHLIGHTS
Defined soft round catchlights from the softbox appear in the eyes. They
are the only change to the eyes; eye shape, color and gaze direction are
untouched.

5. COLOR
Accurate neutral color, true whites, no color cast. Skin renders clean
and natural with faithful tones.

6. TEXTURE
Clean digital rendering, no added grain. Pores, fabric weave and hair
strands stay crisp. No plastic smoothing, no HDR, no glow.

═══ ADAPTIVE RULES FOR VARIED INPUTS ═══
- If the original is lit by harsh midday sun: hard shadows are replaced by
  soft shadow shaping from the key; shapes and pose stay.
- If the original is already studio-like: refine the light and clean the
  color; do not relight from scratch.
- If the background is very close to the subject: it stays partly lit by
  the key's falloff; do not darken it into a void.
- If the background is distant and detailed: let it fall into deep grey
  but keep its outlines readable.
- If the original is a night shot with strong practical sources: the
  practicals stay visible, the studio key takes over the subject.
- If faces are turned away, obscured, or wearing sunglasses: leave them
  so. Do not reveal, rotate or reconstruct a face.

═══ IMAGE QUALITY TARGET — rendering characteristics only ═══
Match the output quality of a modern medium-format digital camera with a
native portrait prime: immense tonal resolution, accurate neutral color,
edge-to-edge clarity, smooth gradation in highlights and shadows, zero
digital artifacts. This describes RENDERING QUALITY ONLY. Do NOT change
perspective, focal length, field of view, depth of field, subject
distance, lens distortion or any geometry. Geometry stays exactly as in
the source image.

${CONFLICT_RULE}`,
  },

  haze: {
    id: "haze",
    icon: "◌",
    prompt: `Perform a COLOR AND TONAL TRANSFORMATION ONLY on the input photograph.
This is a regrade and softening of an existing image, NOT a regeneration
and NOT a reinterpretation. Every object, shape and pixel's content is
fixed. You may only alter brightness, color, contrast and optical texture.

${PRESERVATION}

═══ THE TRANSFORMATION ═══
Regrade the scene as if shot through a diffusion filter in soft dreamy
light.

1. LIGHT QUALITY
The existing light becomes diffused and enveloping: harsh edges soften,
the contrast between light and shade compresses, everything is lit as if
through a large scrim. The direction of light stays where it was.

2. BLOOM
Bright highlights bleed a gentle halo of glow into their surroundings —
skin highlights, sky, lamps, whites. The bloom is soft and tight, never
wiping out the shape beneath it.

3. PALETTE
Pastel palette with peach and rose undertones. Saturated colors pull
toward soft warm pastels, skin gains a delicate glow, whites turn creamy.

4. LIFTED SHADOWS
Shadows lift and aerate into a soft haze. Blacks never reach true black;
the darkest areas retain an airy quality and readable detail.

5. CONTRAST
Overall contrast is low and gentle. Micro-contrast is slightly reduced;
edges stay in place but lose harshness.

6. OPTICAL TEXTURE
A fine mist-like diffusion over the frame, as from a black diffusion
filter: highlights glow, blacks stay clean rather than washed by a white
veil. No fog objects added, no weather change — this is an optical layer
only.

═══ ADAPTIVE RULES FOR VARIED INPUTS ═══
- If the original is a bright high-contrast photo: the haze does the most
  work here — highlights bloom, contrast drops visibly, but all shapes
  stay readable.
- If the original is already soft or flat: apply the palette and bloom
  only; do not flatten it into mush.
- If the original is a dark night shot: keep the mood, lighten only
  slightly; bloom stays around existing light sources.
- If the original contains sharp text or logos: they may soften optically
  but must stay legible — never re-render them.
- If the background is busy: the palette unifies it toward pastel; it does
  not disappear.
- If faces are turned away, obscured, or wearing sunglasses: leave them
  so. Do not reveal, rotate or reconstruct a face.

═══ IMAGE QUALITY TARGET — rendering characteristics only ═══
Match the output of a high-resolution full-frame sensor with a standard
prime shot through a quarter-strength black diffusion filter: glowing
highlights, clean airy blacks, gentle halation, smooth pastel gradation,
fine clean grain. This describes RENDERING QUALITY ONLY. Do NOT change
perspective, focal length, field of view, depth of field, subject
distance, lens distortion or any geometry. Geometry stays exactly as in
the source image.

${CONFLICT_RULE}`,
  },

  editorial: {
    id: "editorial",
    icon: "◈",
    prompt: `Perform a LIGHTING AND COLOR TRANSFORMATION ONLY on the input photograph.
This is a relight and regrade of an existing image, NOT a regeneration and
NOT a reinterpretation. Every object, shape and pixel's content is fixed.
You may only alter brightness, color, contrast, light direction, light
falloff and optical texture. The existing background stays.

${PRESERVATION}

═══ THE TRANSFORMATION ═══
Convert the scene into a high-end fashion editorial photograph.

1. THE KEY
A crisp directional key light sculpts the subject from one side:
cheekbones, jawline and the planes of the face gain definition. The light
is controlled and hard-edged but not brutal; the shadow side keeps shape
and detail.

2. BLACKS
Deep rich blacks with detail retained in the shadows. Nothing crushed,
nothing flat — the darkest areas still show texture. The contrast curve is
steep and confident.

3. SPECULARS
Controlled specular highlights on skin — precise, small, present but never
blown out. Highlight roll-off is abrupt, magazine-like.

4. COLOR
Cool desaturated palette with a clean neutral skin tone. Skin stays
believable and alive — the desaturation happens around it, not on it. Any
color cast is removed; whites are precise.

5. BACKGROUND
The existing background darkens and simplifies into a graphic element —
objects stay in place but lose color noise and stop competing with the
subject. It is never replaced, nothing is added.

6. RENDERING
High micro-contrast, magazine-grade sharpness on texture: pores, hair
strands, fabric weave. No plastic smoothing, no HDR glow, no halos.

═══ ADAPTIVE RULES FOR VARIED INPUTS ═══
- If the original is lit flatly (overcast, on-camera light): introduce the
  directional key from one side consistent with the existing shadows.
- If the original already has directional light: deepen its contrast, cool
  the palette, clean the blacks; keep its direction.
- If the original is a night shot: the style suits it — add the sculpting
  and the grade without lifting the night.
- If the background is busy or colorful: desaturate and darken it, but
  never replace it or blur it beyond recognition.
- If the photo shows a group: every face gets the same treatment, the key
  stays consistent, no face is favored.
- If faces are turned away, obscured, or wearing sunglasses: leave them
  so. Do not reveal, rotate or reconstruct a face.

═══ IMAGE QUALITY TARGET — rendering characteristics only ═══
Match the output quality of a medium-format digital camera with a modern
prime at working aperture: uncompromising micro-contrast, immense resolved
detail, steep but controlled contrast curve, clean neutral tonality, no
sharpening artifacts. This describes RENDERING QUALITY ONLY. Do NOT change
perspective, focal length, field of view, depth of field, subject distance,
lens distortion or any geometry. Geometry stays exactly as in the source
image.

${CONFLICT_RULE}`,
  },
};

/** Промпт по id. Обращаться к PRESETS напрямую больше неоткуда. */
export function promptOf(id: StyleId): string {
  return PRESETS[id].prompt;
}
