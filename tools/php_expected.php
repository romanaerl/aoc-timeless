<?php
// Runs the OLD leaderboard class (advent24/altLeaderboard.php) read-only on a saved AoC JSON
// and prints its results as JSON. Used once to produce tests/fixtures/expected-YEAR.json.
//
//   php tools/php_expected.php ~/Sites/advent24/altLeaderboard.php tests/fixtures/aoc-2024.json 2024 [hai]
//
// Nothing is downloaded: reDownload() is never called, and the JSON path is given explicitly.
[$_, $classFile, $json, $year] = $argv;
include $classFile;
$_GET['year'] = $year;
if (!empty($argv[4])) $_GET['includeHAI'] = 1;

class Dump extends def
{
    function printLine($line) { return $this; }
    function result()
    {
        $perDay = [];
        foreach ($this->memberScoreByDay as $k => $v) {
            if (is_array($v)) $perDay[(string)$k] = $v;   // [day] => counter entries are ints, skip them
        }
        $total = [];
        foreach ($this->membersTotalScore as $mid => $s) $total[(string)$mid] = $s;
        return ['year' => (int)$this->getYear(), 'N' => count($this->memberData), 'total' => $total, 'perDay' => $perDay];
    }
}

$d = new Dump();
$d->setCustomFilename(realpath($json));
$d->run();
echo json_encode($d->result(), JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE), "\n";
