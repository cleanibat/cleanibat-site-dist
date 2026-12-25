<?php
// La page où un client lit et signe son devis, ouverte sous le nom de cleanibat.fr. Ce fichier ne fait que relayer : ni donnée, ni clé ici.
// https://www.cleanibat.fr/devis.php/d/<jeton>  →  la même adresse chez Modal (controleur/chaine/page_client.py).
// Tourne dès PHP 7.4 : la version du serveur n'est pas connue. Source d'origine : controleur-agents, outils/site/devis.php. Essais : tests/essai_devis.py. Mise en ligne : docs/PAGE_DEVIS.md.
const AMONT = 'https://aymeric-59678--devis.modal.run';
header_remove('X-Powered-By');
function non(int $code, string $texte): void {
  $tel = '07 80 90 02 59'; http_response_code($code); header('Cache-Control: no-store'); header('X-Robots-Tag: noindex'); header('Referrer-Policy: no-referrer');
  if (($_SERVER['REQUEST_METHOD'] ?? '') === 'POST') {  // il est en train de signer : la page attend du JSON et affiche « mot ». Sinon, elle dirait « Pas de connexion » sans fin
    header('Content-Type: application/json; charset=utf-8'); echo json_encode(['etat' => 'panne', 'mot' => "$texte Ou appelez-moi au $tel."], JSON_UNESCAPED_UNICODE); exit;
  }
  header('Content-Type: text/html; charset=utf-8');
  echo '<!doctype html><html lang="fr"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Votre devis Cleanibat</title><body style="font:20px/1.5 system-ui,sans-serif;margin:12vh auto;max-width:30em;padding:0 24px;color:#14202b"><p>' . $texte . '</p><p>Ou appelez-moi au <a href="tel:+33' . substr(str_replace(' ', '', $tel), 1) . '">' . $tel . '</a>. Aymeric, de Cleanibat.</p>'; exit;
}
$chemin = $_SERVER['PATH_INFO'] ?? ''; if ($chemin === '' && preg_match('~^/devis\.php(/[^?]*)~', $_SERVER['REQUEST_URI'] ?? '', $m)) $chemin = $m[1];  // certains serveurs ne donnent pas PATH_INFO
$methode = $_SERVER['REQUEST_METHOD'] ?? '';
if (!preg_match('~^/d/[A-Za-z0-9_-]{43}(/[a-z][a-z0-9_.-]{0,30})?$~D', $chemin)) non(404, 'Ce lien n’est pas complet. Ouvrez-le à nouveau depuis notre message.');
if ($methode !== 'GET' && $methode !== 'POST') non(405, 'Ce geste n’est pas possible ici.');
$corps = $methode === 'POST' ? file_get_contents('php://input', false, null, 0, 400001) : null;
if ($corps !== null && strlen($corps) > 400000) non(413, 'La signature est trop lourde. Effacez-la et recommencez.');
$recus = []; $c = curl_init(AMONT . $chemin);
curl_setopt_array($c, [CURLOPT_RETURNTRANSFER => true, CURLOPT_FOLLOWLOCATION => false, CURLOPT_CONNECTTIMEOUT => 10, CURLOPT_TIMEOUT => 45, CURLOPT_PROTOCOLS => CURLPROTO_HTTPS | (getenv('ESSAI') ? CURLPROTO_HTTP : 0),
  CURLOPT_HTTPHEADER => ['X-Client-IP: ' . preg_replace('/[^0-9a-f.:]/i', '', $_SERVER['REMOTE_ADDR'] ?? ''), 'User-Agent: ' . substr(preg_replace('/[^\x20-\x7e]/', '', $_SERVER['HTTP_USER_AGENT'] ?? ''), 0, 300), 'Content-Type: ' . (preg_match('~^[\w/+.-]+(; ?[\w=;" -]+)?$~D', $_SERVER['CONTENT_TYPE'] ?? '') ? $_SERVER['CONTENT_TYPE'] : 'application/json'), 'Expect:'],
  CURLOPT_HEADERFUNCTION => function ($c, $l) use (&$recus) { if (preg_match('/^(content-type|content-disposition|content-security-policy|cache-control|x-robots-tag|referrer-policy|x-content-type-options|x-frame-options|retry-after): *(.+?)\s*$/i', $l, $m)) $recus[strtolower($m[1])] = $m[2]; return strlen($l); }]);
if ($corps !== null) curl_setopt_array($c, [CURLOPT_POST => true, CURLOPT_POSTFIELDS => $corps]);
$r = curl_exec($c); $code = curl_getinfo($c, CURLINFO_RESPONSE_CODE);
if ($r === false || $code < 200 || ($code >= 300 && $code < 400)) non(502, $corps === null ? 'Votre devis ne s’affiche pas pour le moment. Réessayez dans une minute.' : 'Votre réponse n’est peut-être pas arrivée. Réessayez dans une minute, sans crainte : elle ne comptera qu’une fois.');
http_response_code($code); foreach ($recus as $k => $v) header("$k: $v"); header('X-Robots-Tag: noindex'); header('Referrer-Policy: no-referrer'); header('Cache-Control: no-store');
// Le serveur du site remplace ces deux protections par les siennes (vu en ligne le 25/12/2026) : elles sont donc redites dans la page, où il ne touche pas.
if (isset($recus['content-security-policy']) && strpos($recus['content-type'] ?? '', 'text/html') === 0 && ($i = strpos($r, '<meta charset="utf-8">')) !== false)
  $r = substr_replace($r, '<meta http-equiv="Content-Security-Policy" content="' . htmlspecialchars($recus['content-security-policy'], ENT_COMPAT) . '"><meta name="referrer" content="no-referrer">', $i + 22, 0);
echo $r;
