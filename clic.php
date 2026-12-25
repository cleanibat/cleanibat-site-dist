<?php
/**
 * clic.php - compteur maison des clics d'appel et de mail de www.cleanibat.fr.
 *
 * Il additionne, rien d'autre : un nombre par jour, par page et par genre
 * (« tel » ou « mail »). Ni adresse IP, ni cookie, ni identifiant, ni
 * navigateur ne sont enregistrés : l'origine et le navigateur servent
 * seulement à accepter ou refuser le signal, puis sont oubliés.
 *
 * POST page=/x.html&genre=tel[&essai=1]  (assets/js/tracking.js, sendBeacon)
 *      204 = reçu ; 400, 403, 413 = signal refusé ; 503 = compteur en panne.
 *      essai=1 (page ouverte avec ?essai=1) : compté à part.
 * GET  avec l'en-tête x-cle : totaux des 90 derniers jours en JSON (tools/clics.py).
 *
 * Fichiers : clics/AAAA-MM.json dans le dossier privé de contact.php, hors du
 * site : {"clics": {"AAAA-MM-JJ": {"/x.html": {"tel": 3}}}, "essais": {…}}.
 * Essais : tests/test_clic_php.sh. Documentation : docs/TRACKING.md, partie 7.
 */

date_default_timezone_set('Europe/Paris');
umask(0077); // dossier en 700, fichiers en 600

define('CLIC_CLE_SHA256', '853ced9c3a002f2e1c63a1fc41a6c1a905e7e7c4b5c2250da4b4032d1e2c9e2d'); // empreinte de la clé de lecture, jamais la clé
define('CLIC_MAX_JOUR', 500);  // plafond de clics par jour pour tout le site (essais : même plafond, à part)
define('CLIC_MAX_CORPS', 200); // octets

function clic_fin($code, $json = null)
{
    http_response_code($code);
    header('Cache-Control: no-store');
    header('X-Robots-Tag: noindex, nofollow');
    if ($json !== null) {
        header('Content-Type: application/json; charset=utf-8');
        echo json_encode($json, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    }
    exit;
}

/** Même dossier privé que contact.php. '' s'il est inaccessible : on ne compte pas, jamais de repli dans le site. */
function clic_dossier()
{
    $racine = rtrim((string) ($_SERVER['DOCUMENT_ROOT'] ?? ''), '/');
    $dossier = dirname($racine !== '' ? $racine : __DIR__) . '/cleanibat_private/clics';
    if (!is_dir($dossier)) {
        @mkdir($dossier, 0700, true);
    }
    return is_dir($dossier) && is_writable($dossier) ? $dossier : '';
}

/** Contenu d'un fichier du mois. null s'il est abîmé : il n'est alors ni lu ni écrasé. */
function clic_lire($fichier)
{
    if (!is_file($fichier)) {
        return array('clics' => array(), 'essais' => array());
    }
    $mois = json_decode((string) @file_get_contents($fichier), true);
    return is_array($mois['clics'] ?? null) && is_array($mois['essais'] ?? null) ? $mois : null;
}

/** Ajoute 1, sous verrou. false = panne ; ce qui était déjà compté reste intact. */
function clic_ajouter($dossier, $liste, $page, $genre)
{
    $verrou = @fopen($dossier . '/.verrou', 'c');
    if (!$verrou) {
        return false;
    }
    // Attente limitée à 2 s : un verrou bloqué ne doit pas retenir les processus PHP dont le formulaire a besoin.
    for ($n = 0; !flock($verrou, LOCK_EX | LOCK_NB); $n++) {
        if ($n >= 100) {
            fclose($verrou);
            return false;
        }
        usleep(20000);
    }
    $jour = date('Y-m-d');
    $fichier = $dossier . '/' . substr($jour, 0, 7) . '.json';
    $mois = clic_lire($fichier);
    $ok = $mois !== null;
    if ($ok) {
        $total = 0;
        foreach ($mois[$liste][$jour] ?? array() as $genres) {
            $total += array_sum($genres);
        }
        if ($total < CLIC_MAX_JOUR) {
            $mois[$liste][$jour][$page][$genre] = ($mois[$liste][$jour][$page][$genre] ?? 0) + 1;
            // Écrit à côté puis mis en place d'un coup : une coupure ou un disque plein n'abîme pas le fichier.
            $json = json_encode($mois, JSON_UNESCAPED_SLASHES);
            $ok = is_string($json) && @file_put_contents($fichier . '.tmp', $json) === strlen($json)
                && @rename($fichier . '.tmp', $fichier);
        }
    }
    flock($verrou, LOCK_UN);
    fclose($verrou);
    return $ok;
}

$methode = $_SERVER['REQUEST_METHOD'] ?? '';

/* ---- Lecture des totaux (tools/clics.py) ---- */

if ($methode === 'GET') {
    if (!hash_equals(CLIC_CLE_SHA256, hash('sha256', (string) ($_SERVER['HTTP_X_CLE'] ?? '')))) {
        clic_fin(403, array('erreur' => 'cle'));
    }
    $dossier = clic_dossier();
    if ($dossier === '') {
        clic_fin(503, array('erreur' => 'dossier privé inaccessible'));
    }
    $au = date('Y-m-d');
    $du = date('Y-m-d', strtotime('-89 days'));
    $totaux = array('clics' => array(), 'essais' => array());
    foreach (glob($dossier . '/????-??.json') ?: array() as $fichier) {
        if (basename($fichier, '.json') < substr($du, 0, 7)) {
            continue;
        }
        $mois = clic_lire($fichier);
        if ($mois === null) {
            clic_fin(503, array('erreur' => 'fichier abîmé : ' . basename($fichier)));
        }
        foreach (array('clics', 'essais') as $liste) {
            foreach ($mois[$liste] as $jour => $pages) {
                if ($jour >= $du && $jour <= $au) {
                    $totaux[$liste][$jour] = $pages;
                }
            }
        }
    }
    clic_fin(200, array('du' => $du, 'au' => $au, 'plafond' => CLIC_MAX_JOUR,
        'clics' => (object) $totaux['clics'], 'essais' => (object) $totaux['essais']));
}

if ($methode !== 'POST') {
    header('Allow: GET, POST');
    clic_fin(405);
}

/* ---- Réception d'un clic ---- */

// Robots et outils : ignorés sans rien dire (« Cubot » est une marque de téléphones, pas un robot).
$navigateur = (string) ($_SERVER['HTTP_USER_AGENT'] ?? '');
if (!preg_match('~^(Mozilla|Opera)/~', $navigateur)
    || preg_match('~(?<!cu)bot|crawl|spider|slurp|headless|lighthouse|externalhit|preview~i', $navigateur)) {
    clic_fin(204);
}

// Même site seulement : Origin, sinon Referer.
$source = (string) ($_SERVER['HTTP_ORIGIN'] ?? '');
if ($source === '' || $source === 'null') {
    $source = (string) ($_SERVER['HTTP_REFERER'] ?? '');
}
if (!in_array(strtolower((string) parse_url($source, PHP_URL_HOST)), array('www.cleanibat.fr', 'cleanibat.fr'), true)) {
    clic_fin(403);
}

$corps = (string) file_get_contents('php://input', false, null, 0, CLIC_MAX_CORPS + 1);
if (strlen($corps) > CLIC_MAX_CORPS) {
    clic_fin(413);
}
parse_str($corps, $champs);
$genre = $champs['genre'] ?? '';
$page = $champs['page'] ?? '';
if ($page === '/index.html') {
    $page = '/';
}
// Page : /, /x.html ou /dossier/x.html, et le fichier existe vraiment sur le site.
if (!in_array($genre, array('tel', 'mail'), true)
    || !is_string($page)
    || !preg_match('~^/(([a-z0-9-]+/)?[a-z0-9-]+\.html)?$~D', $page)
    || !is_file(__DIR__ . ($page === '/' ? '/index.html' : $page))) {
    clic_fin(400);
}

$dossier = clic_dossier();
$liste = ($champs['essai'] ?? '') === '1' ? 'essais' : 'clics';
clic_fin($dossier !== '' && clic_ajouter($dossier, $liste, $page, $genre) ? 204 : 503);
