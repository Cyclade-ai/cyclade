// Public, read-only missions. The leftmost term names the facet that will be recorded.
export const facets = {
  tools: [
    'learn tutorials getting started introduction apprendre examples getting-started start guide',
    'documentation docs manual reference handbook guides book',
    'features overview concepts why how it works tour about',
    'community contribute contributing events governance foundation',
    'changelog news releases updates blog articles',
    'support help faq questions resources',
    'packages ecosystem plugins integrations libraries extensions tools',
    'showcase customers case studies projects examples solutions',
    'install installation setup build quickstart',
  ],
  academy: [
    'research innovation sciences recherche laboratoires explorations discoveries',
    'study education academics courses degrees undergraduate students admissions programs formations enseignement études',
    'campus life visit libraries library facilities students vie bibliothèque',
    'news stories events actualités agenda articles',
    'about university history mission organisation leadership présentation',
    'schools colleges departments faculties institutes disciplines centres',
    'international global exchange partnerships outreach',
    'alumni community careers faculty opportunities',
  ],
  culture: [
    'visit plan hours admission tickets visiter horaires practical accès',
    'exhibitions events agenda expositions shows programme calendar',
    'collection collections artworks objects art works œuvres explore',
    'learn education resources schools families programmes discovery',
    'about histoire history mission museum architecture building',
    'research conservation library archives publications science',
    'stories articles news magazine blog videos podcasts',
    'artists themes exhibitions galleries projects',
  ],
  public: [
    'services assistance resources information tools démarches help',
    'topics themes data statistics indicators datasets chiffres facts données',
    'news updates stories press publications media actualités articles',
    'research studies projects programmes work reports science policies',
    'about mission organisation overview history who we are propos',
    'countries regions places locations maps local destinations territoires',
    'education guides learning explore initiatives solutions actions',
    'events agenda calendar conférences',
  ],
};
export const scenarios = [
  ['tools', 'rust-lang.org', 'Rust'],
  ['culture', 'www.metmuseum.org', 'The Met'],
  ['academy', 'www.ox.ac.uk', 'Oxford'],
  ['public', 'www.nasa.gov', 'NASA'],
  ['tools', 'www.python.org', 'Python'],
  ['culture', 'www.louvre.fr', 'Louvre'],
  ['academy', 'www.mit.edu', 'MIT'],
  ['public', 'www.unesco.org/en', 'UNESCO'],
  ['tools', 'go.dev', 'Go'],
  ['culture', 'www.tate.org.uk', 'Tate'],
  ['academy', 'www.stanford.edu', 'Stanford'],
  ['public', 'www.esa.int', 'ESA'],
].map(([group, host, name], i) => ({ group, name, url: 'https://' + host, mode: i % 3 === 0 ? 'rules' : 'rank' }));

function add(group, entries) {
  for (const [i, entry] of entries.trim().split('\n').entries()) {
    const [host, ...words] = entry.trim().split(' ');
    scenarios.push({ group, url: 'https://' + host, name: words.join(' '), mode: i % 3 === 1 ? 'rules' : 'rank' });
  }
}

add(
  'tools',
  `
www.postgresql.org PostgreSQL
www.sqlite.org SQLite
www.ruby-lang.org/en/ Ruby
www.perl.org Perl
www.lua.org Lua
www.scala-lang.org Scala
www.haskell.org Haskell
www.julialang.org Julia
www.r-project.org R
www.typescriptlang.org TypeScript
kotlinlang.org Kotlin
dart.dev Dart
www.swift.org Swift
ziglang.org Zig
elixir-lang.org Elixir
clojure.org Clojure
ocaml.org OCaml
www.php.net PHP
deno.com Deno
nodejs.org/en Node
react.dev React
angular.dev Angular
svelte.dev Svelte
vuejs.org Vue
www.djangoproject.com Django
rubyonrails.org Rails
laravel.com Laravel
flask.palletsprojects.com/en/stable/ Flask
fastapi.tiangolo.com FastAPI
www.sphinx-doc.org/en/master/ Sphinx
www.mkdocs.org MkDocs
docusaurus.io Docusaurus
gohugo.io Hugo
jekyllrb.com Jekyll
vite.dev Vite
www.astro.build Astro
nuxt.com Nuxt
nextjs.org Next
tailwindcss.com Tailwind
getbootstrap.com Bootstrap
www.w3.org W3C
www.gnu.org GNU
git-scm.com Git
www.kernel.org Linux
www.freebsd.org FreeBSD
www.debian.org Debian
www.openbsd.org OpenBSD
www.netbsd.org NetBSD
archlinux.org Arch Linux
www.fedoraproject.org Fedora
www.gnome.org GNOME
kde.org KDE
www.libreoffice.org LibreOffice
www.blender.org Blender
www.gimp.org GIMP
inkscape.org Inkscape
krita.org Krita
www.audacityteam.org Audacity
www.videolan.org VLC
www.openshot.org OpenShot
www.ffmpeg.org FFmpeg
godotengine.org Godot
numpy.org NumPy
pandas.pydata.org Pandas
scipy.org SciPy
matplotlib.org Matplotlib
scikit-learn.org/stable/ scikit-learn
pytorch.org PyTorch
www.tensorflow.org TensorFlow
jupyter.org Jupyter
`,
);

add(
  'academy',
  `
www.cam.ac.uk Cambridge
www.ed.ac.uk Edinburgh
www.ucl.ac.uk University College London
www.imperial.ac.uk Imperial College
www.bristol.ac.uk Bristol
www.gla.ac.uk Glasgow
www.manchester.ac.uk Manchester
www.birmingham.ac.uk Birmingham
www.nottingham.ac.uk Nottingham
www.sheffield.ac.uk Sheffield
www.leeds.ac.uk Leeds
www.lse.ac.uk LSE
www.kcl.ac.uk King's College
www.cardiff.ac.uk Cardiff
www.liverpool.ac.uk Liverpool
www.bath.ac.uk Bath
www.durham.ac.uk Durham
www.york.ac.uk York
www.st-andrews.ac.uk St Andrews
www.tcd.ie Trinity College Dublin
www.ucd.ie University College Dublin
www.harvard.edu Harvard
www.princeton.edu Princeton
www.yale.edu Yale
www.columbia.edu Columbia
www.cornell.edu Cornell
www.dartmouth.edu Dartmouth
www.brown.edu Brown
www.upenn.edu Pennsylvania
www.berkeley.edu Berkeley
www.ucla.edu UCLA
www.caltech.edu Caltech
www.cmu.edu Carnegie Mellon
www.duke.edu Duke
www.jhu.edu Johns Hopkins
www.nyu.edu NYU
www.uchicago.edu Chicago
www.northwestern.edu Northwestern
www.umich.edu Michigan
www.washington.edu Washington
www.gatech.edu Georgia Tech
www.utexas.edu Austin
www.bu.edu Boston
www.purdue.edu Purdue
www.rice.edu Rice
www.utoronto.ca Toronto
www.ubc.ca British Columbia
www.mcgill.ca McGill
uwaterloo.ca Waterloo
www.umontreal.ca Montréal
www.ualberta.ca Alberta
www.sydney.edu.au Sydney
www.unimelb.edu.au Melbourne
www.unsw.edu.au UNSW
www.monash.edu Monash
www.anu.edu.au Australian National University
www.auckland.ac.nz Auckland
www.nus.edu.sg Singapore
www.hku.hk Hong Kong
www.u-tokyo.ac.jp/en/ Tokyo
www.kyoto-u.ac.jp/en Kyoto
ethz.ch/en.html ETH Zürich
www.epfl.ch/en/ EPFL
www.unige.ch Genève
www.uzh.ch/en.html Zurich
www.kuleuven.be/english KU Leuven
www.ugent.be/en Ghent
www.uclouvain.be Louvain
www.unibo.it/en Bologna
www.lunduniversity.lu.se Lund
www.helsinki.fi/en Helsinki
www.aalto.fi/en Aalto
www.uu.nl/en Utrecht
www.universiteitleiden.nl/en Leiden
www.tudelft.nl/en/ Delft
www.uva.nl/en Amsterdam
www.tum.de/en/ Munich
www.uni-heidelberg.de/en Heidelberg
www.ku.dk/english/ Copenhagen
www.uio.no/english/ Oslo
www.sorbonne-universite.fr Sorbonne
www.universite-paris-saclay.fr Paris Saclay
www.ens.psl.eu ENS
www.polytechnique.edu Polytechnique
www.sciencespo.fr Sciences Po
www.univ-grenoble-alpes.fr Grenoble
www.univ-lyon1.fr Lyon
www.univ-lille.fr Lille
www.univ-bordeaux.fr Bordeaux
`,
);

add(
  'culture',
  `
www.britishmuseum.org British Museum
www.vam.ac.uk Victoria and Albert
www.nationalgallery.org.uk London National Gallery
www.nhm.ac.uk Natural History Museum
www.sciencemuseum.org.uk Science Museum
www.iwm.org.uk Imperial War Museums
www.rmg.co.uk Royal Museums Greenwich
www.nationalgalleries.org National Galleries of Scotland
www.nms.ac.uk National Museums Scotland
www.nationaltrust.org.uk National Trust
www.english-heritage.org.uk English Heritage
www.rijksmuseum.nl/en Rijksmuseum
www.vangoghmuseum.nl/en Van Gogh Museum
www.mauritshuis.nl/en/ Mauritshuis
www.stedelijk.nl/en Stedelijk
www.museodelprado.es/en Prado
www.museoreinasofia.es/en Reina Sofia
www.museothyssen.org/en Thyssen
www.guggenheim-bilbao.eus/en/ Guggenheim Bilbao
www.uffizi.it/en Uffizi
www.musee-orsay.fr/fr Orsay
www.centrepompidou.fr/fr/ Centre Pompidou
www.musee-rodin.fr Musée Rodin
www.musee-orangerie.fr/fr Orangerie
www.quaibranly.fr Quai Branly
www.mucem.org Mucem
www.chateauversailles.fr Versailles
www.bnf.fr/fr BnF
www.cite-sciences.fr Cité des sciences
www.si.edu Smithsonian
www.nga.gov National Gallery of Art
www.moma.org MoMA
www.guggenheim.org Guggenheim
whitney.org Whitney
www.brooklynmuseum.org Brooklyn
www.frick.org Frick
www.amnh.org American Museum of Natural History
www.artic.edu Art Institute of Chicago
www.fieldmuseum.org Field Museum
www.mfa.org Museum of Fine Arts Boston
www.gardnermuseum.org Gardner
www.philamuseum.org Philadelphia Museum of Art
www.clevelandart.org Cleveland Museum
www.getty.edu Getty
www.lacma.org LACMA
www.sfmoma.org SFMOMA
www.exploratorium.edu Exploratorium
www.denverartmuseum.org Denver Art Museum
www.dma.org Dallas
www.seattleartmuseum.org Seattle Art Museum
www.rom.on.ca Royal Ontario Museum
ago.ca Art Gallery of Ontario
www.gallery.ca National Gallery Canada
www.ngv.vic.gov.au National Gallery Victoria
www.artgallery.nsw.gov.au Sydney Art Gallery
australian.museum Australian Museum
www.tepapa.govt.nz Te Papa
www.loc.gov Library of Congress
www.nypl.org New York Public Library
www.bpl.org Boston Public Library
www.nla.gov.au National Library Australia
www.britannica.com Britannica
www.europeana.eu/en Europeana
www.sydneyoperahouse.com Sydney Opera
www.carnegiehall.org Carnegie Hall
www.metopera.org Metropolitan Opera
www.operadeparis.fr Paris Opera
www.royalballetandopera.co.uk Royal Ballet
www.bfi.org.uk British Film Institute
www.festival-cannes.com Festival de Cannes
`,
);

add(
  'public',
  `
www.un.org/en/ Nations Unies
www.unicef.org UNICEF
www.undp.org UNDP
www.unep.org UNEP
www.fao.org FAO
www.wfp.org WFP
www.ilo.org ILO
www.unhcr.org UNHCR
www.who.int WHO
www.oecd.org/en/ OECD
www.worldbank.org World Bank
www.imf.org IMF
www.wto.org WTO
www.iea.org IEA
www.irena.org IRENA
www.ipcc.ch IPCC
www.iucn.org IUCN
www.worldwildlife.org WWF
www.nature.org Nature Conservancy
www.wri.org World Resources Institute
www.greenpeace.org/international/ Greenpeace
www.icrc.org/en ICRC
www.doctorswithoutborders.org MSF
www.wikimedia.org Wikimedia
okfn.org Open Knowledge
home.cern CERN
www.eso.org/public/ ESO
www.nsf.gov NSF
www.noaa.gov NOAA
www.usgs.gov USGS
www.nps.gov NPS
www.epa.gov EPA
www.energy.gov Energy
www.nist.gov NIST
www.census.gov Census
www.transportation.gov Transport
www.usda.gov USDA
www.sierraclub.org Sierra Club
www.data.gov Open data
www.usa.gov USA
www.canada.ca/en.html Canada
www.statcan.gc.ca/en/start Statistics Canada
www.gov.uk United Kingdom
www.ons.gov.uk ONS
www.metoffice.gov.uk Met Office
www.insee.fr/fr/ INSEE
www.cnrs.fr/fr CNRS
www.inria.fr/fr INRIA
www.inrae.fr INRAE
www.data.gouv.fr Data France
www.ademe.fr ADEME
www.paris.fr Paris
www.lyon.fr Lyon
www.bordeaux.fr Bordeaux
www.toulouse.fr Toulouse
montreal.ca Montréal
www.london.gov.uk London
www.nyc.gov New York
www.boston.gov Boston
www.seattle.gov Seattle
www.toronto.ca Toronto
www.sydney.com Sydney
www.visitlondon.com London Travel
www.visitbritain.com UK Travel
www.visitscotland.com Scotland
www.ireland.com Ireland
www.visitnorway.com Norway
www.visitfinland.com Finland
visitsweden.com Sweden
www.visitdenmark.com Denmark
www.myswitzerland.com Switzerland
www.austria.info Austria
www.germany.travel Germany
www.italia.it Italy
www.spain.info Spain
www.visitportugal.com Portugal
www.france.fr France
www.australia.com Australia
www.newzealand.com New Zealand
www.japan.travel Japan
`,
);

function indexCases(group, intent, entries) {
  for (const [i, entry] of entries.trim().split('\n').entries()) {
    const [host, ...words] = entry.trim().split(' ');
    scenarios.push({
      group,
      url: 'https://' + host,
      name: words.join(' '),
      series: 'index',
      intent,
      mode: i % 2 ? 'rules' : 'rank',
    });
  }
}

indexCases(
  'reference',
  'guides examples documentation usage tutorials reference',
  `
developer.mozilla.org/en-US/docs/Web/JavaScript JavaScript
developer.chrome.com/docs/ Chrome
web.dev/learn/ Web development
docs.github.com/en GitHub
docs.gitlab.com GitLab
docs.docker.com Docker
kubernetes.io/docs/home/ Kubernetes
helm.sh/docs/ Helm
docs.ansible.com Ansible
developer.hashicorp.com/terraform/docs Terraform
www.pulumi.com/docs/ Pulumi
www.linuxfoundation.org Linux Foundation
nginx.org/en/docs/ nginx
httpd.apache.org/docs/2.4/ Apache HTTPD
caddyserver.com/docs/ Caddy
www.haproxy.com/documentation/ HAProxy
redis.io/docs/latest/ Redis
dev.mysql.com/doc/ MySQL
mariadb.com/docs MariaDB
www.mongodb.com/docs/ MongoDB
www.elastic.co/docs Elasticsearch
www.cockroachlabs.com/docs/ CockroachDB
duckdb.org/docs/stable/ DuckDB
clickhouse.com/docs ClickHouse
www.prisma.io/docs Prisma
orm.drizzle.team/docs/overview Drizzle
docs.sqlalchemy.org/en/20/ SQLAlchemy
www.sqlitetutorial.net SQLite tutorial
www.jooq.org/doc/latest/manual/ jOOQ
docs.pydantic.dev/latest/ Pydantic
docs.astral.sh/uv/ uv
pip.pypa.io/en/stable/ pip
python-poetry.org/docs/ Poetry
docs.conda.io Conda
docs.pytest.org/en/stable/ pytest
docs.cypress.io Cypress
jestjs.io/docs/getting-started Jest
vitest.dev/guide/ Vitest
mochajs.org Mocha
www.selenium.dev/documentation/ Selenium
pptr.dev Puppeteer
storybook.js.org/docs Storybook
babeljs.io/docs/ Babel
webpack.js.org/concepts/ Webpack
rollupjs.org Rollup
esbuild.github.io esbuild
pnpm.io/motivation pnpm
yarnpkg.com Yarn
docs.npmjs.com npm
bun.sh/docs Bun
prettier.io/docs/ Prettier
eslint.org/docs/latest/ ESLint
biomejs.dev/guides/getting-started/ Biome
docs.racket-lang.org Racket
www.erlang.org/doc/ Erlang
hexdocs.pm/elixir/ Elixir language
crystal-lang.org/reference/ Crystal
nim-lang.org/docs/manual.html Nim
dlang.org/spec/spec.html D
docs.oracle.com/en/java/ Java
docs.spring.io/spring-boot/ Spring Boot
quarkus.io/guides/ Quarkus
guides.micronaut.io Micronaut
docs.gradle.org/current/userguide/userguide.html Gradle
www.baeldung.com/java-tutorial Java tutorial
junit.org JUnit
learn.microsoft.com/en-us/dotnet/ .NET
docs.unity3d.com/Manual/ Unity
www.learncpp.com C++ tutorial
en.cppreference.com/w/ C++ reference
cplusplus.com/reference/ C++ library
cmake.org/cmake/help/latest/ CMake
mesonbuild.com Meson
bazel.build/docs Bazel
llvm.org/docs/ LLVM
www.boost.org/doc/ Boost
www.qt.io/development/ Qt
docs.wxwidgets.org wxWidgets
www.vim.org/docs.php Vim
neovim.io/doc/user/ Neovim
code.visualstudio.com/docs VS Code
www.jetbrains.com/help/idea/ IntelliJ
`,
);

indexCases(
  'data-science',
  'scientific computing functions analysis examples documentation',
  `
scikit-image.org/docs/stable/ Scikit image
seaborn.pydata.org Seaborn
www.statsmodels.org/stable/ Statsmodels
plotly.com/python/ Plotly
docs.bokeh.org/en/latest/ Bokeh
altair-viz.github.io Altair
docs.xarray.dev/en/stable/ Xarray
docs.dask.org/en/stable/ Dask
docs.pola.rs Polars
docs.rapids.ai RAPIDS
docs.jax.dev/en/latest/ JAX
keras.io Keras
huggingface.co/docs Transformers
lightgbm.readthedocs.io/en/stable/ LightGBM
xgboost.readthedocs.io/en/stable/ XGBoost
catboost.ai/docs/en/ CatBoost
www.nltk.org NLTK
spacy.io/usage spaCy
networkx.org/documentation/stable/ NetworkX
www.sympy.org/en/ SymPy
docs.opencv.org/4.x/ OpenCV
pillow.readthedocs.io/en/stable/ Pillow
www.pygame.org/docs/ Pygame
www.h5py.org HDF5 Python
www.astropy.org Astropy
www.qgis.org QGIS
gdal.org/en/stable/ GDAL
www.openstreetmap.org/help OSM
leafletjs.com Leaflet
openlayers.org OpenLayers
maplibre.org MapLibre
www.osgeo.org OSGeo
geopandas.org/en/stable/ GeoPandas
shapely.readthedocs.io/en/stable/ Shapely
docs.sciml.ai SciML
www.sagemath.org SageMath
www.wolframalpha.com/examples/ Wolfram
docs.octave.org/latest/ Octave
www.gnuplot.info Gnuplot
www.latex-project.org LaTeX
ctan.org TeX archive
typst.app/docs/ Typst
quarto.org/docs/guide/ Quarto
rmarkdown.rstudio.com R Markdown
www.tidyverse.org Tidyverse
cran.rstudio.com CRAN
www.bioconductor.org Bioconductor
datasette.io Datasette
www.metabase.com/docs/latest/ Metabase
d3js.org D3
www.chartjs.org/docs/latest/ Chart.js
observablehq.com/plot/ Observable Plot
www.highcharts.com/docs Highcharts
www.tableau.com/learn Tableau
www.geogebra.org GeoGebra
www.desmos.com Desmos
`,
);

indexCases(
  'infrastructure',
  'configuration installation deployment guide examples user manual',
  `
www.rabbitmq.com/docs RabbitMQ
nats.io NATS
www.postman.com/learning-center/ Postman
curl.se/docs/ curl
www.wireshark.org/docs/ Wireshark
www.netdata.cloud Netdata
prometheus.io/docs/introduction/overview/ Prometheus
grafana.com/docs/ Grafana
opentelemetry.io/docs/ OpenTelemetry
www.jaegertracing.io/docs/ Jaeger
www.fluentd.org Fluentd
podman.io Podman
containerd.io containerd
k3s.io K3s
kind.sigs.k8s.io kind
www.envoyproxy.io Envoy
istio.io/latest/docs/ Istio
linkerd.io Linkerd
www.consul.io Consul
www.nomadproject.io Nomad
www.jenkins.io/doc/ Jenkins
argo-cd.readthedocs.io/en/stable/ Argo CD
fluxcd.io/flux/ Flux
docs.buildbot.net/latest/ Buildbot
docs.travis-ci.com Travis
circleci.com/docs/ CircleCI
www.bitbucket.org/product/guides Bitbucket
docs.gitea.com Gitea
forgejo.org/docs/ Forgejo
mercurial-scm.org Mercurial
www.fossil-scm.org Fossil
www.redmine.org/projects/redmine/wiki Redmine
www.mediawiki.org/wiki/MediaWiki MediaWiki
www.dokuwiki.org/dokuwiki DokuWiki
docs.nextcloud.com Nextcloud
owncloud.com OwnCloud
docs.mattermost.com Mattermost
zulip.com/help/ Zulip
matrix.org/docs/ Matrix
docs.joinmastodon.org Mastodon
joinpeertube.org PeerTube
ghost.org/docs/ Ghost
wordpress.org/documentation/ WordPress
www.drupal.org/docs Drupal
docs.joomla.org Joomla
docs.moodle.org Moodle
docs.typo3.org TYPO3
docs.strapi.io Strapi
directus.io/docs/ Directus
symfony.com/doc/current/ Symfony
expressjs.com Express
fastify.dev/docs/latest/ Fastify
nestjs.com NestJS
docs.adonisjs.com Adonis
www.phoenixframework.org Phoenix
sinatrarb.com Sinatra
www.gatsbyjs.com/docs/ Gatsby
www.11ty.dev/docs/ Eleventy
www.getzola.org/documentation/ Zola
docs.getpelican.com/en/latest/ Pelican
docs.readthedocs.io/en/stable/ Read the Docs
squidfunk.github.io/mkdocs-material/ Material
pandoc.org Pandoc
asciidoctor.org Asciidoctor
commonmark.org CommonMark
www.mermaidchart.com Mermaid
graphviz.org Graphviz
plantuml.com PlantUML
www.diagrams.net diagrams.net
`,
);

indexCases(
  'reading',
  'books stories chapters publications discovery digital collections',
  `
www.gutenberg.org Project Gutenberg
standardebooks.org Standard Ebooks
openlibrary.org Open Library
archive.org Internet Archive
librivox.org LibriVox
www.cambridge.org Cambridge University Press
www.openbookpublishers.com Open Book Publishers
www.gutenberg.net.au Australia eBooks
www.poetryfoundation.org Poetry Foundation
poets.org Poets
www.poetryarchive.org Poetry Archive
www.hathitrust.org HathiTrust
dp.la DPLA
www.torontopubliclibrary.ca Toronto Public Library
www.spl.org Seattle Public Library
www.lapl.org Los Angeles Public Library
www.chipublib.org Chicago Public Library
www.theguardian.com/books Books
theconversation.com/fr The Conversation
www.pbs.org PBS
www.npr.org NPR
www.smithsonianmag.com Smithsonian Magazine
www.scientificamerican.com Scientific American
www.quantamagazine.org Quanta
www.newscientist.com New Scientist
www.nature.com Nature
www.science.org Science
arxiv.org arXiv
www.sciencedirect.com ScienceDirect
www.plos.org PLOS
www.frontiersin.org Frontiers
www.openedition.org OpenEdition
www.persee.fr Persée
www.cairn.info Cairn
hal.science HAL
doaj.org DOAJ
www.crossref.org Crossref
www.datacite.org DataCite
openalex.org OpenAlex
zenodo.org Zenodo
www.figshare.com Figshare
www.semanticscholar.org Semantic Scholar
www.researchgate.net ResearchGate
www.jstor.org JSTOR
www.openculture.com Open Culture
www.opencolleges.edu.au Open Colleges
www.open.ac.uk Open University
www.khanacademy.org Khan Academy
www.edx.org edX
www.coursera.org Coursera
www.futurelearn.com FutureLearn
www.fun-mooc.fr/fr/ France Université Numérique
www.opencourselibrary.org Open Course Library
openstax.org OpenStax
www.oercommons.org OER Commons
www.ck12.org CK12
www.saylor.org Saylor
www.wolfram.com Wolfram
www.mathsisfun.com Maths
www.maa.org Mathematics Association
www.ams.org Mathematical Society
www.siam.org Applied Mathematics
nrich.maths.org NRICH
www.iop.org Institute of Physics
www.aps.org American Physical Society
www.aip.org American Institute of Physics
cosmosmagazine.com Cosmos
space.com Space
earthsky.org EarthSky
www.planetary.org Planetary Society
www.iau.org International Astronomical Union
europeanspaceflight.com European Spaceflight
skyandtelescope.org Sky and Telescope
www.spaceweather.com SpaceWeather
www.spacetelescope.org Hubble
webbtelescope.org Webb
`,
);

indexCases(
  'open-web',
  'manual examples concepts introduction accessible web design standards',
  `
www.w3schools.com Web tutorials
www.freecodecamp.org/news/ FreeCodeCamp
www.theodinproject.com Odin Project
www.codecademy.com Codecademy
javascript.info JavaScript Guide
eloquentjavascript.net Eloquent JavaScript
exploringjs.com JavaScript books
developer.apple.com/documentation/ Apple
docs.aws.amazon.com AWS
cloud.google.com/docs Google Cloud
developers.cloudflare.com Cloudflare
www.digitalocean.com/community/tutorials DigitalOcean
docs.netlify.com Netlify
vercel.com/docs Vercel
render.com/docs Render
fly.io/docs/ Fly
docs.railway.com Railway
supabase.com/docs Supabase
docs.convex.dev Convex
graphql.org/learn/ GraphQL
www.apollographql.com/docs/ Apollo
trpc.io/docs tRPC
zod.dev Zod
ajv.js.org Ajv
json-schema.org JSON Schema
json.org JSON
yaml.org YAML
toml.io/en/ TOML
protobuf.dev Protocol Buffers
grpc.io/docs/ gRPC
swagger.io/docs/ Swagger
www.openapis.org OpenAPI
www.rfc-editor.org RFC Editor
www.ietf.org IETF
www.iana.org IANA
www.icann.org ICANN
www.internetsociety.org Internet Society
whatwg.org WHATWG
webaim.org WebAIM
www.a11yproject.com A11y Project
www.accessibility-developer-guide.com Accessibility Developer Guide
inclusive-components.design Inclusive Components
www.nngroup.com/articles/ UX research
www.smashingmagazine.com Smashing Magazine
alistapart.com A List Apart
css-tricks.com CSS Tricks
www.sitepoint.com SitePoint
www.htmldog.com HTML Dog
cssreference.io CSS reference
htmlreference.io HTML reference
caniuse.com Browser compatibility
webplatform.github.io/docs/ WebPlatform
webcomponents.org Web Components
lit.dev/docs/ Lit
stenciljs.com/docs/introduction Stencil
alpinejs.dev Alpine
htmx.org/docs/ HTMX
hyperscript.org Hyperscript
jquery.com jQuery
lodash.com Lodash
underscorejs.org Underscore
momentjs.com Moment
date-fns.org date-fns
day.js.org Day.js
rxjs.dev RxJS
redux.js.org Redux
mobx.js.org MobX
reactrouter.com React Router
tanstack.com TanStack
mui.com/material-ui/ Material UI
chakra-ui.com Chakra
mantine.dev Mantine
ant.design Ant Design
www.radix-ui.com Radix
ui.shadcn.com/docs shadcn
headlessui.com Headless UI
bulma.io/documentation/ Bulma
get.foundation Foundation
sass-lang.com/documentation/ Sass
lesscss.org Less
postcss.org PostCSS
styled-components.com/docs Styled Components
emotion.sh/docs/introduction Emotion
threejs.org Three.js
www.babylonjs.com Babylon.js
pixijs.com PixiJS
phaser.io Phaser
p5js.org p5
processing.org Processing
openframeworks.cc openFrameworks
createjs.com CreateJS
chartkick.com Chartkick
raphaeljs.com Raphael
`,
);

indexCases(
  'creative',
  'art studio tutorials audio production video editing community projects documentation',
  `
docs.blender.org/manual/en/latest/ blender
docs.krita.org/en/ krita
www.darktable.org darktable
rawtherapee.com rawtherapee
www.digikam.org digikam
www.scribus.net scribus
www.photopea.com/learn/ photopea
imagemagick.org imagemagick
www.graphicsmagick.org graphicsmagick
www.libvips.org libvips
www.shotcut.org shotcut
kdenlive.org kdenlive
obsproject.com obsproject
gstreamer.freedesktop.org gstreamer
handbrake.fr handbrake
mpv.io mpv
ardour.org ardour
lmms.io lmms
musescore.org musescore
lilypond.org lilypond
puredata.info puredata
supercollider.github.io supercollider
csound.com csound
mixxx.org mixxx
www.hydrogen-music.org hydrogen-music
www.reaper.fm reaper
musicbrainz.org musicbrainz
www.freecad.org freecad
openscad.org openscad
www.kicad.org kicad
www.renpy.org renpy
libgdx.com libgdx
love2d.org love2d
bevy.org bevy
www.raylib.com raylib
www.libsdl.org libsdl
www.sfml-dev.org sfml-dev
www.mono-project.com mono-project
www.openal.org openal
www.openexr.com openexr
www.khronos.org khronos
www.openimageio.org openimageio
`,
);

indexCases(
  'engineering',
  'architecture operating systems reference examples packages maintenance handbook documentation',
  `
www.dragonflybsd.org dragonflybsd
www.haiku-os.org haiku-os
www.illumos.org illumos
www.linuxfromscratch.org linuxfromscratch
www.alpinelinux.org alpinelinux
www.gentoo.org gentoo
nixos.org nixos
www.opensuse.org opensuse
www.centos.org centos
rockylinux.org rockylinux
almalinux.org almalinux
www.linuxmint.com linuxmint
www.mageia.org mageia
www.slackware.com slackware
voidlinux.org voidlinux
busybox.net busybox
www.musl-libc.org musl-libc
www.freedesktop.org freedesktop
www.x.org x
wayland.freedesktop.org wayland
www.xfce.org xfce
www.enlightenment.org enlightenment
i3wm.org i3wm
swaywm.org swaywm
www.qemu.org qemu
www.virtualbox.org virtualbox
libvirt.org libvirt
linuxcontainers.org linuxcontainers
www.openstack.org openstack
www.valgrind.org valgrind
www.doxygen.nl doxygen
antora.org antora
www.tcl.tk tcl
www.raku.org raku
common-lisp.net common-lisp
www.sbcl.org sbcl
www.quicklisp.org quicklisp
www.scheme.org scheme
racket-lang.org racket-lang
www.chicken-scheme.org chicken-scheme
opam.ocaml.org opam
www.smlnj.org smlnj
`,
);

indexCases(
  'mapping',
  'maps cartography earth observation satellite terrain data collections geographical information systems',
  `
proj.org PROJ
grass.osgeo.org GRASS GIS
www.geoserver.org GeoServer
www.geotools.org GeoTools
mapserver.org MapServer
www.naturalearthdata.com Natural Earth
www.opengeospatial.org OGC
www.postgis.net PostGIS
libgeos.org GEOS
www.geonames.org GeoNames
epsg.io EPSG
docs.mapbox.com Mapbox
docs.maptiler.com MapTiler
cesium.com Cesium
www.ogc.org OGC
www.earthdata.nasa.gov Earthdata
earthexplorer.usgs.gov Earth Explorer
www.gebco.net GEBCO
www.eumetsat.int Eumetsat
`,
);
