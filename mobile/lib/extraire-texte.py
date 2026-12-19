# Extrait le texte d'un document (Word, OpenDocument, PowerPoint, EPUB, page web) pour la commande « apprendre ».
# Sans dépendance : seulement la bibliothèque standard de Python.
import html, html.parser, re, sys, zipfile


class Texte(html.parser.HTMLParser):
    BLOCS = {'p', 'div', 'br', 'li', 'tr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'section', 'article', 'pre', 'blockquote', 'table'}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.morceaux, self.cache = [], 0

    def handle_starttag(self, tag, attrs):
        if tag in ('script', 'style', 'noscript', 'svg', 'nav', 'footer'):
            self.cache += 1
        if tag in self.BLOCS:
            self.morceaux.append('\n')
        if tag in ('h1', 'h2', 'h3') and not self.cache:
            self.morceaux.append('# ')
        if tag == 'li' and not self.cache:
            self.morceaux.append('- ')

    def handle_endtag(self, tag):
        if tag in ('script', 'style', 'noscript', 'svg', 'nav', 'footer') and self.cache:
            self.cache -= 1
        if tag in self.BLOCS:
            self.morceaux.append('\n')

    def handle_data(self, d):
        if not self.cache:
            self.morceaux.append(d)


def depuis_html(t):
    p = Texte()
    p.feed(t)
    return ''.join(p.morceaux)


def depuis_xml(x, para):
    x = re.sub(r'<(%s)\b[^>]*/>' % para, '\n', x)
    x = re.sub(r'</(%s)>' % para, '\n', x)
    x = re.sub(r'<w:tab/>|<text:tab/>', '\t', x)
    return html.unescape(re.sub(r'<[^>]+>', '', x))


def depuis_zip(f):
    z = zipfile.ZipFile(f)
    noms = z.namelist()
    lire = lambda n: z.read(n).decode('utf-8', 'replace')
    if 'word/document.xml' in noms:  # Word
        return depuis_xml(lire('word/document.xml'), 'w:p')
    if 'content.xml' in noms:  # OpenDocument (LibreOffice)
        return depuis_xml(lire('content.xml'), 'text:p|text:h')
    diapos = sorted([n for n in noms if re.match(r'ppt/slides/slide\d+\.xml$', n)], key=lambda n: int(re.findall(r'\d+', n)[-1]))
    if diapos:  # PowerPoint
        return '\n\n'.join('--- Diapo %d ---\n' % (i + 1) + '\n'.join(html.unescape(t) for t in re.findall(r'<a:t>(.*?)</a:t>', lire(n), re.S))
                           for i, n in enumerate(diapos))
    pages = [n for n in noms if re.search(r'\.x?html?$', n, re.I)]
    if pages:  # EPUB
        return '\n\n'.join(depuis_html(lire(n)) for n in sorted(pages))
    raise SystemExit('Format de fichier compressé inconnu (ni Word, ni OpenDocument, ni PowerPoint, ni EPUB).')


mode, f = sys.argv[1], sys.argv[2]
t = depuis_zip(f) if mode == 'zip' else depuis_html(open(f, encoding='utf-8', errors='replace').read())
t = re.sub(r'[ \t]+\n', '\n', t)
t = re.sub(r'\n{3,}', '\n\n', t).strip()
sys.stdout.write(t + '\n')
