"use client";
import {useState} from "react";
import Link from "next/link";
type Line={id:string;side:"debit"|"credit";amount:string;account_id:string;
  sub_account_id:string|null;memo:string|null;tax_name:string|null;account_name:string};
type Props={journal:{id:string;updated_at:string;description:string};lines:Line[];
  accounts:{id:string;name:string}[];
  subAccounts:{id:string;account_id:string;name:string}[]};
export default function CorrectionEditor({journal,lines:initial,accounts,subAccounts}:Props){
  const [lines,setLines]=useState(initial);
  const [description,setDescription]=useState(journal.description);
  const [reason,setReason]=useState("");
  const [busy,setBusy]=useState(false);
  const [result,setResult]=useState("");
  const [correctedId,setCorrectedId]=useState("");
  const edit=(id:string,changes:Partial<Line>)=>setLines(prev=>prev.map(l=>l.id===id?{...l,...changes}:l));
  const debit=lines.filter(l=>l.side==="debit");
  const credit=lines.filter(l=>l.side==="credit");
  const inputStyle={width:"100%",padding:"8px",minWidth:0};
  const field=(l:Line|undefined)=>l?<>
    <td><select value={l.account_id} disabled={busy||!!correctedId} style={inputStyle}
      aria-label={l.side==="debit"?"借方科目":"貸方科目"}
      onChange={e=>edit(l.id,{account_id:e.target.value,sub_account_id:null})}>
      {accounts.map(a=><option key={a.id} value={a.id}>{a.name}</option>)}
    </select></td>
    <td><select value={l.sub_account_id||""} disabled={busy||!!correctedId}
      style={inputStyle} aria-label={l.side==="debit"?"借方補助":"貸方補助"}
      onChange={e=>edit(l.id,{sub_account_id:e.target.value||null})}>
      <option value="">指定なし</option>
      {subAccounts.filter(s=>s.account_id===l.account_id).map(s=><option value={s.id} key={s.id}>{s.name}</option>)}
    </select></td>
    <td className="num">{Number(l.amount).toLocaleString("ja-JP")}円</td>
  </>:<><td/><td/><td/></>;
  async function submit(){
    if(busy||correctedId||reason.trim().length<4)return;
    if(!window.confirm("元の仕訳を残して、逆仕訳と訂正仕訳を2件確定登録します。取り消せません。実行しますか？"))return;
    setBusy(true);setResult("");
    try{
      const response=await fetch(`/api/journals/${journal.id}/correct`,{
        method:"POST",headers:{"content-type":"application/json"},
        body:JSON.stringify({updated_at:journal.updated_at,reason,description,
          lines:lines.map(l=>({id:l.id,account_id:l.account_id,
            sub_account_id:l.sub_account_id,tax_name:l.tax_name,memo:l.memo}))})
      });
      const json=await response.json() as {ok?:boolean;error?:string;replacement_id?:string};
      if(!response.ok||!json.ok)throw Error(json.error||"訂正を保存できませんでした");
      setCorrectedId(json.replacement_id||"");
      setResult("逆仕訳と訂正仕訳を確定登録しました。");
    }catch(e){setResult(e instanceof Error?e.message:"通信エラー");}
    finally{setBusy(false);}
  }
  return <section style={{display:"grid",gap:16}}>
    <label style={{display:"grid",gap:5}}>
      訂正理由（必須、4文字以上）
      <textarea value={reason} disabled={busy||!!correctedId} maxLength={500} rows={2}
        onChange={e=>setReason(e.target.value)} style={{maxWidth:750,padding:10}}/>
    </label>
    <label style={{display:"grid",gap:5}}>
      訂正後の仕訳摘要
      <input value={description} disabled={busy||!!correctedId} maxLength={500}
        onChange={e=>setDescription(e.target.value)} style={{...inputStyle,maxWidth:750}}/>
    </label>
    <div style={{overflowX:"auto"}}>
      <table className="journal-review-table">
        <colgroup>
          <col style={{width:"19%"}}/><col style={{width:"18%"}}/><col style={{width:"13%"}}/>
          <col style={{width:"19%"}}/><col style={{width:"18%"}}/><col style={{width:"13%"}}/>
        </colgroup>
        <thead><tr><th>借方科目</th><th>借方補助</th><th className="num">借方金額</th>
          <th>貸方科目</th><th>貸方補助</th><th className="num">貸方金額</th></tr></thead>
        <tbody>{Array.from({length:Math.max(debit.length,credit.length)},(_,i)=>(
          <tr key={i}>{field(debit[i])}{field(credit[i])}</tr>
        ))}</tbody>
      </table>
    </div>
    <details className="journal-review-details">
      <summary>税区分・明細摘要を編集</summary>
      <div className="journal-review-detail-grid">
        {lines.map(l=><div key={l.id} style={{display:"contents"}}>
          <strong>{l.side==="debit"?"借方":"貸方"}：{accounts.find(a=>a.id===l.account_id)?.name||l.account_name}</strong>
          <label>税区分
            <input value={l.tax_name||""} style={inputStyle} maxLength={100} disabled={busy||!!correctedId}
              onChange={e=>edit(l.id,{tax_name:e.target.value||null})}/>
          </label>
          <label>明細摘要
            <input value={l.memo||""} style={inputStyle} maxLength={1000} disabled={busy||!!correctedId}
              onChange={e=>edit(l.id,{memo:e.target.value||null})}/>
          </label>
        </div>)}
      </div>
    </details>
    <p>金額・日付・明細数は変更できません。訂正理由と勘定科目・補助科目・摘要・税区分を修正できます。</p>
    <div><button type="button" onClick={submit} disabled={busy||!!correctedId||reason.trim().length<4}>
      {busy?"登録中...":"逆仕訳と訂正仕訳を登録する"}
    </button></div>
    {result&&<p role="status">{result}</p>}
    {correctedId&&<p><Link href={`/journals/review/${correctedId}`}>訂正後の仕訳を開く</Link></p>}
  </section>;
}
