/** Pure, side-effect-free merchant normalization for GMO debit reconciliation. */
export const normalize=s=>String(s||"").normalize("NFKC").toLowerCase().replace(/[\s　\-―ー－・＊*／/()（）]/g,"");
const aliases=[
  ["seveneleven","セブンイレブン"],
  ["mybasket","まいばすけっと"],
  ["yaoko","ヤオコー"],
  ["familymart","ファミリーマート"],
  ["フアミリマト","ファミリーマート"],
  ["ministop","ミニストップ"],
  ["lawson","ローソン"],
  ["starbucks","スターバックス"],
  ["mcdonald","マクドナルド"],
  ["kawachiyakuhin","カワチ薬品"],
  ["yoshiya","よしや"],
  ["oshiyokujidokorokameya","御食事処かめや"],
  ["doutor","ドトール"],
  ["hanamaruudon","はなまる"],
  ["yamashitahonki","山下本気うどん"],
  ["tsuruha","ツルハドラッグ"],
  ["belc","ベルク"],
  ["marugameseimen","丸亀製麺"],
  ["aomicoffee","青海珈琲"],
  ["moukotanmen","蒙古タンメン中本"]
];
export function merchantKey(s){let x=normalize(s);for(const [a,b] of aliases)if(x.includes(a))return normalize(b);return x;}
export function merchantEquals(a,b){const x=merchantKey(a),y=merchantKey(b);return x.length>=3&&y.length>=3&&(x.includes(y)||y.includes(x));}
