# Скоуп MVP

## 1. Что это

**Luma Talbot** · `@LumaTalbot` · «Твоё селфи, снятое заново.»

Телеграм-бот, который переснимает селфи в одной из шести профессиональных эстетик.
Человек присылает своё фото, выбирает свет и цвет — получает тот же кадр, снятый будто на хорошую камеру и обработанный руками ретушёра.

Ключевое обещание: **тот же человек, другой свет.** Не «сделаем красивее», а «снимем заново».

Продукт живёт целиком внутри Telegram. Веба нет, приложения нет, регистрации нет.

### 1.1. Имя и подача

Имя выбрано так, чтобы читаться как человек, а не как сервис. **Luma** — канал яркости, ровно та часть изображения, которую бот переписывает. **Talbot** — Уильям Генри Фокс Тальбот, изобретатель калотипии и один из отцов фотографии.

Отсюда позиционирование: **это фотограф, а не нейросеть.** Слова «нейросеть», «AI», «генерация» и «промпт» в интерфейсе не появляются. Но и персонажа из Luma не делаем: бот не говорит о себе в первом лице как о живом человеке и не имеет биографии. Инструмент с именем фотографа, не более.

**Аватарка** — «Вспышка»: точечный источник света в лоб, ступенчатые концентрические зоны спада, тёплое ядро на глубоком сине-чёрном. Приоритет при отрисовке — читаемость в 32 пикселя, потому что именно так аватарка выглядит в списке чатов. Без текста, без камеры, без диафрагмы, без слова AI.

## 2. Аудитория

Личные фото и селфи. Основной вход — холодный трафик из Threads и Reels.

Портрет входящего:
- увидел ролик «до/после», перешёл по ссылке, находится в боте меньше минуты;
- фото уже снято на телефон и лежит в галерее;
- результат нужен прямо сейчас, чтобы выложить его в ту же ленту;
- не знает и не хочет знать, какая нейросеть под капотом.

Отсюда два следствия для интерфейса. Первое: бесплатная обработка выдаётся **до** любых объяснений — человек должен увидеть результат раньше, чем прочитает про цены. Второе: выбор модели, разрешения, промпта и прочей механики на экраны не выносится вообще.

Две локали: `ru` и `en`. Оплата в звёздах одинакова для обеих, отдельного прайса для англоязычных не нужно.

## 3. Отличие от OneSelfie

Проект наследует движок [oneselfie-bot](https://github.com/iluvu-vedma/oneselfie-bot), но это другой продукт.

| | OneSelfie | Этот проект |
|---|---|---|
| Что выбирает человек | нейросеть из четырёх | эстетику из шести |
| Промпт | пишет сам | зашит в пресет |
| Модель | видна, влияет на цену | скрыта, одна на всё |
| Баланс | в искрах ✨ | в обработках |
| Локали | `ru` | `ru` + `en` |
| Upstash | общий аккаунт | **отдельный аккаунт** |

Переносится: очередь на чат, схема колбэков, аварийный добор, дизайн-система экранов, админка, проверочные скрипты.
Вырезается: реестр моделей, экран выбора модели, свободный ввод промпта, режим «описать словами».

Сделал три вещи: убрал механику `PROMPT_TAIL` и склейки (промпт теперь один цельный текст на пресет), вставил твой промпт для `flash` дословно, переписал остальные пять в том же формате — защита внешности теперь встроена в каждый промпт блоком `ABSOLUTE PRESERVATION`. Вот изменённые куски документа, остальное не тронуто.

---

### 4 Правило неизменности

Ядро продукта — лицо. Если модель перерисует нос, уберёт родинку или
«похорошеет» кожу, человек напишет «это не я» и потребует деньги назад.
Это главный риск продукта, и он снимается не кодом, а промптом.

Каждый промпт — один цельный самодостаточный текст на пресет. Промпт не
собирается из частей и ничего не доклеивает: защита внешности встроена
в сам текст.

Опора защиты — блок `ABSOLUTE PRESERVATION` в начале каждого промпта.
Он одинаков дословно во всех шести: геометрия лица, текстура кожи,
волосы, одежда и текст на ней, фон, кадрирование, число людей — всё,
что нельзя трогать. Ниже блока идут только правила света, цвета и
текстуры. Замыкает каждый промпт одинаковый `CONFLICT RULE`: если
стиль требует изменить форму, дорисовать объект или переосмыслить
сцену — эта часть стиля пропускается, верность оригиналу важнее look'а.

Правка любого пресета — это правка целого промпта. Блоки
`ABSOLUTE PRESERVATION` и `CONFLICT RULE` при правке переносятся без
изменений: расхождение между стилями по сохранности означает, что часть
обработок начнёт менять внешность, а часть нет, и причину будет
не найти.
```

### 4.2. Промпты

Полные тексты. Один пресет — один промпт, без склейки.
```

**`flash` — Ночная вспышка** — твой текст дословно, без изменений:

```
Perform a LIGHTING AND COLOR TRANSFORMATION ONLY on the input photograph. 
This is a relight and regrade of an existing image, NOT a regeneration and 
NOT a reinterpretation. Every object, shape and pixel's content is fixed. 
You may only alter brightness, color, contrast, light falloff and optical 
texture.

═══ ABSOLUTE PRESERVATION — overrides everything below ═══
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
- Number of people and animals: unchanged.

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

═══ CONFLICT RULE ═══
If any part of this style would require changing shapes, adding objects, 
altering a face, or reinterpreting the scene — skip that part and apply 
less styling. Fidelity to the original photo always outranks the look.
```

**`film` — Плёнка 35 мм**

```
Perform a COLOR AND TONAL REGRADE ONLY on the input photograph.
This is a film emulation of an existing image, NOT a regeneration and
NOT a reinterpretation. Every object, shape and pixel's content is fixed.
You may only alter tone, color, grain and optical texture. Do not change
the direction or quality of the existing light.

═══ ABSOLUTE PRESERVATION — overrides everything below ═══
[идентичен блоку `flash` дословно]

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

═══ CONFLICT RULE ═══
[идентичен `flash` дословно]
```

**`golden` — Золотой час**

```
Perform a LIGHTING AND COLOR TRANSFORMATION ONLY on the input photograph.
This is a relight and regrade of an existing image, NOT a regeneration and
NOT a reinterpretation. Every object, shape and pixel's content is fixed.
You may only alter brightness, color, contrast, light direction, light
falloff and optical texture.

═══ ABSOLUTE PRESERVATION — overrides everything below ═══
[идентичен `flash` дословно]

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

═══ CONFLICT RULE ═══
[идентичен `flash` дословно]
```

**`studio` — Студийный портрет**

```
Perform a LIGHTING AND COLOR TRANSFORMATION ONLY on the input photograph.
This is a relight and regrade of an existing image, NOT a regeneration and
NOT a reinterpretation. Every object, shape and pixel's content is fixed.
You may only alter brightness, color, contrast, light falloff and optical
texture. The existing background stays — it is never replaced by a studio
backdrop.

═══ ABSOLUTE PRESERVATION — overrides everything below ═══
[идентичен `flash` дословно]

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

═══ CONFLICT RULE ═══
[идентичен `flash` дословно]
```

**`haze` — Дымка**

```
Perform a COLOR AND TONAL TRANSFORMATION ONLY on the input photograph.
This is a regrade and softening of an existing image, NOT a regeneration
and NOT a reinterpretation. Every object, shape and pixel's content is
fixed. You may only alter brightness, color, contrast and optical texture.

═══ ABSOLUTE PRESERVATION — overrides everything below ═══
[идентичен `flash` дословно]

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

═══ CONFLICT RULE ═══
[идентичен `flash` дословно]
```

**`editorial` — Глянец**

```
Perform a LIGHTING AND COLOR TRANSFORMATION ONLY on the input photograph.
This is a relight and regrade of an existing image, NOT a regeneration and
NOT a reinterpretation. Every object, shape and pixel's content is fixed.
You may only alter brightness, color, contrast, light direction, light
falloff and optical texture. The existing background stays.

═══ ABSOLUTE PRESERVATION — overrides everything below ═══
[идентичен `flash` дословно]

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

═══ CONFLICT RULE ═══
[идентичен `flash` дословно]
```

## 5. Экономика

**Модель:** Nano Banana Pro, 1/2K. Себестоимость **$0.09** за кадр.
Базовая Nano Banana 2 дешевле на треть, но на ночной вспышке и глянце хуже держит черты лица — экономия трёх центов не стоит возвратов.

**Баланс хранится в обработках, не в кредитах.** Модель одна, цена одна — промежуточная валюта ничего не добавляет, а «у тебя осталось 3 обработки» понятнее, чем «у тебя 117 искр». Если когда-нибудь появится вторая модель с другой ценой, баланс придётся мигрировать в кредиты; на MVP этого не будет.

### 5.1. Лестница пакетов

| Пакет | Цена | За обработку | Скидка |
|---|---|---|---|
| 1 обработка | 39 ⭐ | 39.00 ⭐ | — |
| 5 обработок | 169 ⭐ | 33.80 ⭐ | −13% |
| 10 обработок | 299 ⭐ | 29.90 ⭐ | −23% |
| 25 обработок | 719 ⭐ | 28.76 ⭐ | −26% |
| 50 обработок | 1399 ⭐ | 27.98 ⭐ | −28% |
| 100 обработок | 2739 ⭐ | 27.39 ⭐ | −30% |

Потолок скидки — 30%, он приходится ровно на верхний пакет. Цена за обработку монотонно убывает; это проверяется скриптом, а не глазами.

Пакет на 25 идёт по 719 ⭐, а не по 649: при 649 скидка составляла бы 33% и пробивала собственный потолок.

### 5.2. Юнит-экономика

Выплата за звезду — **$0.013** (13 $ за 1000 ⭐ через Fragment, после доли Telegram). Ставка подтверждена на живом выводе, а не принята оценкой.

| | Выручка с кадра | Себестоимость | Нетто | Кратность |
|---|---|---|---|---|
| Разовая покупка | $0.507 | $0.09 | $0.417 | ×5.6 |
| Верхний пакет | $0.356 | $0.09 | $0.266 | ×4.0 |

Маржа кратная на всей лестнице, так что скидка безопасна даже при ошибке в оценке выплаты на треть.

**Расхождение с исходной ценой.** В начале обсуждалась цена 49 ₽ за обработку; 39 ⭐ по курсу проекта (1 ⭐ ≈ 1,5 ₽) это около 58 ₽. В рекламных материалах писать «от 39 ⭐», а не «49 ₽» — иначе человек придёт с одной цифрой в голове и увидит другую.

### 5.3. Бесплатная обработка

- **Одна на пользователя, навсегда.** Ключ — Telegram chat_id.
- **Полноразмерная, без водяного знака.** Вотермарка убивает вау-эффект, ради которого человек пришёл из рилса, и лишает бесплатного распространения: люди выкладывают результат сами.
- **Глобальный потолок 100 бесплатных в сутки.** Страховка от того, что вирусный ролик за ночь выжжет бюджет. Худший случай — $9 в день, около $270 в месяц.
- Потолок исчерпан → человек видит не отказ, а честный текст: бесплатные на сегодня разобрали, приходи завтра или бери пакет. Кнопка пакета на этом же экране.

Накрутка новыми аккаунтами возможна и на MVP допускается: бороться дороже, чем терять.

## 6. Онбординг

До приветствия человек проходит три ворот. Порядок обязателен.

```
1. Язык              ru / en, две кнопки
2. Подписка на канал обязательна
3. Документы и 18+   одно нажатие
   → приветствие
```

### 6.1. Экран документов

Ссылки идут строками внутри сообщения, не кнопками: четыре кнопки-ссылки уводят из бота четырьмя способами и разрывают экран. Кнопка одна — «Принимаю».

> • [Публичная оферта](https://telegra.ph/PUBLICHNAYA-OFERTA-08-18-26)
> • [Политика конфиденциальности](https://telegra.ph/POLITIKA-KONFIDENCIALNOSTI-08-18-107)
> • [Согласие на обработку персональных данных](https://telegra.ph/SOGLASIE-NA-OBRABOTKU-PERSONALNYH-DANNYH-08-18-58)
>
> Продолжая, вы подтверждаете, что вам исполнилось 18 лет и вы принимаете условия использования сервиса.

**Согласие фиксируется.** В момент нажатия пишутся идентификатор, время и версия документов. Изменилась версия — человек проходит эти ворота заново. Незафиксированное согласие юридически не существует, и вся конструкция из трёх документов теряет смысл.

**Документы на русском.** Англоязычная аудитория получит русские тексты — это дыра, которую надо закрыть до продвижения за пределами рунета. На запуске в русскоязычных Threads и Reels терпимо.

### 6.2. Подписка

Проверяется через членство в канале; бот должен быть админом канала. Проверка идёт **молча**: если человек уже подписан, экран подписки не рисуется вообще.

Перепроверяется на онбординге и перед бесплатной обработкой. **Человек с оплаченным балансом не перепроверяется никогда** — он заплатил, и требовать от него подписку значит получить возврат и жалобу вместо повторной покупки.

**Это самые дорогие ворота во всей воронке.** Они единственные уводят человека из бота, причём до того, как он увидел хоть один результат. Поэтому положение ворот — переключатель `SUB_GATE` со значениями `before` и `after_free`: первое растит канал, второе растит конверсию в первый результат. Какое выгоднее — вопрос к цифрам первых дней, а не к мнению. Обязательно измерить оба.

## 7. Главный сценарий

Фото идёт первым. Человек приходит из ролика с уже снятым селфи, и просить его сначала листать меню — терять половину входящих.

```
0. /start  →  язык  →  подписка  →  документы          (один раз, см. 6)

1. Приветствие + сетка примеров шести стилей
   → «Пришли своё фото»

2. Человек отправляет фото
   → бот показывает сетку шести стилей кнопками

3. Нажатие на стиль
   → экран «обрабатываю», задача уходит в очередь
   → списывается обработка (или тратится бесплатная)

4. Через 15–40 секунд
   → готовый кадр приходит ОТДЕЛЬНЫМ сообщением
   → под ним: «Ещё раз в другом стиле» / «Новое фото»

5. Баланс кончился
   → экран пакетов, оплата звёздами, возврат в точку выхода
```

**От фото до результата — одно нажатие.** Это и есть проверка на то, что поток не разъехался.

Побочный путь для тех, кто пришёл поглазеть: с главного экрана можно открыть галерею стилей, посмотреть примеры «до/после» по каждому и уже оттуда попросить прислать фото.

### 7.1. Что бот принимает

Вход один — фотография. Всё остальное надо обработать текстом, а не молчанием.

| Что прислали | Что делает бот |
|---|---|
| Фото в сжатии Telegram | штатный путь |
| Фото файлом (без сжатия) | принимает — качество исходника выше, это плюс |
| Альбом из нескольких фото | берёт первое, остальные игнорирует, говорит об этом одной строкой |
| Видео, кружок, стикер, GIF | «Пришли фотографию», без нотаций |
| Документ не-картинка | то же |
| Текст вместо фото | напоминание про фото; свободного промпта в продукте нет |
| Кадр без людей | обрабатывает — пресеты меняют свет и цвет, на пейзаже это тоже работает |

Ни один из этих случаев не списывает обработку.

### 7.2. Атрибуция трафика

Продвижение идёт из двух каналов сразу — Threads и Reels, — и без разметки ссылок узнать, какой из них приносит платящих, невозможно. Разметка ставится **до первого ролика**, а не когда «пойдёт объём»: задним числом данные не восстановятся.

Механика — deeplink-параметр Telegram:

```
https://t.me/LumaTalbot?start=th01     ← Threads, ролик 1
https://t.me/LumaTalbot?start=rl_flash ← Reels, ролик про ночную вспышку
```

Правила: только латиница, цифры, `_` и `-`, до 64 символов. Метка пишется в профиль **один раз, при первом старте**, и дальше не перезаписывается — иначе человек, вернувшийся по другой ссылке, испортит атрибуцию первого касания.

Считаем по каждой метке четыре числа: пришло, прислало фото, потратило бесплатную, купило. Этого достаточно, чтобы понять, какой ролик приводит зрителей, а какой — покупателей. Это разные ролики, и разница обычно большая.

## 8. Границы MVP

**В скоупе**
- Шесть пресетов, один вход фотографией
- Бесплатная обработка: одна на человека, 100 в сутки на всех
- Пакеты за звёзды, шесть номиналов
- Локали `ru` и `en`
- Повтор того же фото в другом стиле без повторной загрузки
- Админка, унаследованная от OneSelfie: дашборд, здоровье, лог сбоев, карточка человека, ручной возврат
- Автовозврат обработки при **техническом** сбое: API отдал ошибку, пустой ответ или не ответил за отведённое время
- Разметка ссылок по каналам продвижения и счётчики по каждой метке
- Онбординг: язык, обязательная подписка на канал, согласие с документами и 18+
- Фиксация согласия с версией документов

**Вне скоупа**
- Разбор брака по качеству. Кадр пришёл, но не понравился — это не сбой, обработка списана. Решено сознательно.
- Бесплатная перегенерация
- Рублёвый эквайринг (самозанятость оформляется, подключаем на объёме)
- Пакетная обработка нескольких фото разом
- Хранение галереи работ пользователя
- Реферальная программа
- Собственная модерация входящих фото — полагаемся на фильтр провайдера и возрастное подтверждение
- Английские версии оферты, политики и согласия
- Веб-версия, мобильное приложение, SSR — продукт не выходит за пределы Telegram

## 9. Метрики

Считаем с первого дня, иначе продвижение в Threads будет вслепую.

| Метрика | Зачем |
|---|---|
| Прошёл язык / нажал `/start` | отвал на первом же экране |
| Подписался / дошёл до ворот подписки | **цена канала в потерянных людях** |
| Принял документы / подписался | отвал на юридическом экране |
| Дошёл до первого фото / нажал `/start` | сквозная проходимость онбординга |
| Использовал бесплатную / прислал фото | работает ли первый экран |
| Купил / использовал бесплатную | **главная метрика оффера** |
| Обработок на платящего | глубина потребления, выбор пакета |
| Распределение по шести стилям | какие пресеты мёртвые, что резать |
| Второй заход через сутки+ | есть ли продукт или только аттракцион |
| Доля технических сбоев | здоровье |
| Медианное время кадра | терпимость ожидания |
| Те же цифры в разрезе метки источника | какой ролик приводит зрителей, а какой покупателей |

Отвал на каждых воротах считается отдельно. Онбординг добавил три экрана перед первым результатом, и если сквозная проходимость окажется ниже половины, дешевле переставить `SUB_GATE` в `after_free`, чем снимать новые ролики.

Все метрики воронки считаются **дважды**: в целом и по метке источника. Без второго разреза цифры показывают, что происходит, но не показывают, что делать.

## 10. Что проверить руками до запуска

- [x] Слаг Nano Banana Pro в каталоге kie — **проверено**
- [ ] Форма запроса `task/create` и тела колбэка по актуальной документации kie: слаг подтверждён, контракт — нет
- [ ] Все шесть промптов на одном и том же лице: видна ли разница между стилями и держится ли хвост неизменности
- [ ] Тот же прогон на сложном материале: очки, борода, тёмная кожа, групповое фото, фото в полный рост
- [x] Ставка выплаты за звезду через Fragment — **проверено, 13 $ за 1000 ⭐**
- [ ] Оплата звёздами от начала до конца на живом аккаунте, включая возврат в точку выхода
- [ ] Длина названий стилей и лейблов пакетов в обеих локалях на узком экране
- [ ] Альбом из нескольких фото разом: очередь на чат оставляет один экран
- [ ] Нажатие кнопки ровно в момент прихода кадра: экран не раздваивается
- [ ] Исчерпание дневного потолка бесплатных: текст, а не ошибка
- [ ] Вторая бесплатная тем же человеком: отказ, баланс не тронут
- [ ] Отказ провайдера: обработка вернулась на баланс
- [ ] Онбординг целиком на чистом аккаунте: язык, подписка, документы, приветствие
- [ ] Повторный `/start` подписанного и согласившегося: сразу приветствие, ворот нет
- [ ] Отписка от канала после онбординга: бесплатная требует подписку, платный баланс — нет
- [ ] Бот не админ канала: проверка подписки падает внятно, а не молча пускает всех
- [ ] Три ссылки на документы открываются и ведут туда, куда должны
- [ ] Смена версии документов: согласие запрашивается заново
- [ ] Deeplink с меткой: метка записалась при первом старте и не перезаписалась при повторном заходе по другой ссылке
- [ ] Видео, стикер и текст вместо фото: внятный текст, обработка не списана
- [ ] Аватарка в списке чатов на светлой и тёмной теме

## 11. Порядок работ

Вехи упорядочены по риску: сначала то, что может обнулить проект целиком, потом то, что можно доделывать на живом трафике.

**0. Проверка оффера. До первой строки кода.**
Шесть промптов на пяти своих лицах в плейграунде kie. Если хвост неизменности не держит внешность или стили не отличаются глазами — продукта нет, и остальные вехи бессмысленны. Это единственная веха, которая может закрыть проект.

**1. Скелет.** Вебхук, Upstash, экраны `home` и `styles`, реакция на входящее фото. Без генерации и без денег.

**1.5. Онбординг.** Язык, подписка, документы, фиксация согласия. Ставится до открытия бота людям: пускать трафик без принятого согласия нельзя, а дописать его задним числом к уже пришедшим невозможно.

**2. Генерация.** Заливка в kie, `createTask` с колбэком, `/api/kie-callback`, `/api/sweep`, внешний минутный планировщик, бесплатная обработка с потолком суток.

**3. Деньги.** Пакеты, счета в звёздах, идемпотентность платежа, возврат при техническом сбое.

**4. Метки и счётчики.** Deeplink-атрибуция и воронка в разрезе источника. Ставится **до первого ролика**, иначе данные первых дней потеряны навсегда.

**5. Примеры до/после.** Шесть реальных пар на своих фото — это контент, а не код, но без него экран стилей продаёт пустоту.

**6. Локаль `en`.**

**7. Админка.** Дашборд, здоровье, журналы, карточка человека, ручной возврат.
