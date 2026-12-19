/** Онлайн-радіо для екрана. Ті самі станції, що в акваріумі (assets/radio.json). Усі — mp3-стріми. */
export interface RadioStation { id: string; title: string; url: string; group?: "cliamp" }

export const RADIO_STATIONS: readonly RadioStation[] = [
  { id: "relax",     title: "Radio Relax",      url: "https://online.radiorelax.ua/RadioRelax" },
  { id: "lounge",    title: "Lounge FM",        url: "https://cast.mediaonline.net.ua/loungefm" },
  { id: "jazz",      title: "Radio Jazz",       url: "https://online.radiojazz.ua/RadioJazz" },
  { id: "classic",   title: "Classic Radio",    url: "https://online.classicradio.ua/ClassicRadio" },
  { id: "melodia",   title: "Мелодія FM",       url: "https://online.melodiafm.ua/MelodiaFM" },
  { id: "promin",    title: "Радіо Промінь",    url: "https://radio.ukr.radio/ur2-mp3" },
  { id: "bayraktar", title: "Радіо Байрактар",  url: "https://online.radiobayraktar.ua/RadioBayraktar" },
  { id: "nashe",     title: "Наше Радіо",       url: "https://online.nasheradio.ua/NasheRadio" },
  { id: "hitfm",     title: "Хіт FM",           url: "https://online.hitfm.ua/HitFM" },
  { id: "kissfm",    title: "Kiss FM",          url: "https://online.kissfm.ua/KissFM" },
  { id: "nrj",       title: "NRJ Україна",      url: "https://cast.mediaonline.net.ua/nrj" },
  { id: "roks",      title: "Радіо ROKS",       url: "https://online.radioroks.ua/RadioROKS" },
  { id: "ur1",       title: "Українське радіо", url: "https://radio.ukr.radio/ur1-mp3" },
  { id: "kultura",   title: "Радіо Культура",   url: "https://radio.ukr.radio/ur3-mp3" },
  // cliamp: жанрові стріми без реклами й ведучих, список — https://radio.cliamp.stream/stations (2026-12-19), CORS відкритий
  { id: "cliamp-lofi",         title: "Lo-Fi",               url: "https://radio.cliamp.stream/lofi/stream", group: "cliamp" },
  { id: "cliamp-meditative",   title: "Meditative Ambient",  url: "https://radio.cliamp.stream/meditative/stream", group: "cliamp" },
  { id: "cliamp-synthwave",    title: "Synthwave",           url: "https://radio.cliamp.stream/synthwave/stream", group: "cliamp" },
  { id: "cliamp-edm",          title: "EDM",                 url: "https://radio.cliamp.stream/edm/stream", group: "cliamp" },
  { id: "cliamp-omarchy",      title: "Omarchy",             url: "https://radio.cliamp.stream/omarchy/stream", group: "cliamp" },
  { id: "cliamp-chiptune",     title: "Chiptunes",           url: "https://radio.cliamp.stream/chiptune/stream", group: "cliamp" },
  { id: "cliamp-amiga",        title: "Amiga",               url: "https://radio.cliamp.stream/amiga/stream", group: "cliamp" },
  { id: "cliamp-ncs",          title: "NCS",                 url: "https://radio.cliamp.stream/ncs/stream", group: "cliamp" },
  { id: "cliamp-ncs-house",    title: "NCS House",           url: "https://radio.cliamp.stream/ncs-house/stream", group: "cliamp" },
  { id: "cliamp-ncs-dubstep",  title: "NCS Dubstep",         url: "https://radio.cliamp.stream/ncs-dubstep/stream", group: "cliamp" },
  { id: "cliamp-ncs-dnb",      title: "NCS Drum & Bass",     url: "https://radio.cliamp.stream/ncs-dnb/stream", group: "cliamp" },
  { id: "cliamp-ncs-trap",     title: "NCS Trap",            url: "https://radio.cliamp.stream/ncs-trap/stream", group: "cliamp" },
  { id: "cliamp-ncs-phonk",    title: "NCS Phonk",           url: "https://radio.cliamp.stream/ncs-phonk/stream", group: "cliamp" },
  { id: "cliamp-ncs-pop",      title: "NCS Pop",             url: "https://radio.cliamp.stream/ncs-pop/stream", group: "cliamp" },
  { id: "cliamp-ncs-chill",    title: "NCS Chill",           url: "https://radio.cliamp.stream/ncs-chill/stream", group: "cliamp" },
];

export const radioById = (id: string) => RADIO_STATIONS.find((s) => s.id === id);
