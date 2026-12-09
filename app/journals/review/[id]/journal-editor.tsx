"use client";
import { Fragment, useState } from "react";
import { useRouter } from "next/navigation";
type Line={id:string;line_no:number;side:"debit"|"credit";amount:string;account_id:string;
  sub_account_id:string|null;account_name:string;sub_account_name:string|null;memo:string|null;tax_name:string|null};
type Props={journal:{id:string;status:string;description:string;updated_at:string;is_closed:boolean};
  lines:Line[];accounts:{id:string;name:string}[];subAccounts:{id:string;account_id:string;name:string}[]};
export default function JournalEditor({journal,lines:initial,accounts,subAccounts}:Props){
  const router=useRouter();
  const [lines,setLines]=useState(initial);
  const [description,setDescription]=useState(journal.description);
  const [revision,setRevision]=useState(journal.updated_at);
  const [status,setStatus]=useState(journal.status);
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState("");
  const locked=status!=="draft"||journal.is_closed;
  const edit=(id:string,changes:Partial<Line>)=>setLines(old=>old.map(l=>l.id===id?{...l,...changes}:l));
  const debit=lines.filter(l=>l.side==="debit").reduce((v,l)=>v+Number(l.amount),0);
  const credit=lines.filter(l=>l.side==="credit").reduce((v,l)=>v+Number(l.amount),0);
  async function submit(action:"save"|"post"){
    if(locked||busy)return;
    if(action==="post"&&!window.confirm("この仕訳を確定します。確定後は直接修正できません。実行しますか？"))return;
    setBusy(true);setMessage("");
    try{
      const response=await fetch(`/api/journals/${journal.id}`,{
        method:"POST",headers:{"content-type":"application/json"},
        body:JSON.stringify({action,updated_at:revision,description,
          lines:lines.map(({id,account_id,sub_account_id,memo,tax_name})=>({
            id,account_id,sub_account_id,memo,tax_name
          }))})
      });
      const json=await response.json() as {ok?:boolean;error?:string;status?:string;updated_at?:string};
      if(!response.ok||!json.ok)throw new Error(json.error||"処理に失敗しました");
      setStatus(json.status||status);
      setRevision(json.updated_at||revision);
      setMessage(action==="post"?"確定しました。":"下書きを保存しました。");
      router.refresh();
    }catch(e){setMessage(e instanceof Error?e.message:"通信エラー");}
    finally{setBusy(false);}
  }
  const debitLines=lines.filter(l=>l.side==="debit");
  const creditLines=lines.filter(l=>l.side==="credit");
  const pairCount=Math.max(debitLines.length,creditLines.length);
  const inputStyle={padding:"7px 8px",width:"100%",minWidth:0,fontSize:13};
  const renderSide=(line:Line|undefined)=>line?(
    <>
      <td><select aria-label={line.side==="debit"?"借方科目":"貸方科目"} disabled={locked||busy}
        value={line.account_id} style={inputStyle}
        onChange={e=>edit(line.id,{account_id:e.target.value,sub_account_id:null})}>
        {accounts.map(a=><option key={a.id} value={a.id}>{a.name}</option>)}
      </select></td>
      <td><select aria-label={line.side==="debit"?"借方補助科目":"貸方補助科目"} disabled={locked||busy}
        value={line.sub_account_id||""} style={inputStyle}
        onChange={e=>edit(line.id,{sub_account_id:e.target.value||null})}>
        <option value="">指定なし</option>
        {subAccounts.filter(s=>s.account_id===line.account_id).map(s=><option key={s.id} value={s.id}>{s.name}</option>)}
      </select></td>
      <td className="num">{Number(line.amount).toLocaleString("ja-JP")}円</td>
    </>
  ):<><td /><td /><td /></>;
  return <section style={{display:"grid",gap:16}}>
    <label style={{display:"grid",gap:5,maxWidth:700}}>
      仕訳摘要
      <input disabled={locked||busy} value={description} maxLength={500}
        onChange={e=>setDescription(e.target.value)} style={{...inputStyle,maxWidth:520}}/>
    </label>
    <div style={{overflowX:"auto"}}>
      <table className="journal-review-table">
        <colgroup>
          <col style={{width:"19%"}} /><col style={{width:"18%"}} /><col style={{width:"13%"}} />
          <col style={{width:"19%"}} /><col style={{width:"18%"}} /><col style={{width:"13%"}} />
        </colgroup>
        <thead><tr>
          <th>借方科目</th><th>借方補助</th><th className="num">借方金額</th>
          <th>貸方科目</th><th>貸方補助</th><th className="num">貸方金額</th>
        </tr></thead>
        <tbody>{Array.from({length:pairCount},(_,i)=>(
          <tr key={i}>{renderSide(debitLines[i])}{renderSide(creditLines[i])}</tr>
        ))}</tbody>
      </table>
    </div>
    <details className="journal-review-details">
      <summary>税区分・明細摘要を編集</summary>
      <div className="journal-review-detail-grid">
        {lines.map(line=>(
          <Fragment key={line.id}>
            <strong>{line.side==="debit"?"借方":"貸方"} {line.line_no}：{accounts.find(a=>a.id===line.account_id)?.name||line.account_name}</strong>
            <label>税区分
              <input disabled={locked||busy} value={line.tax_name||""} maxLength={100} style={inputStyle}
                onChange={e=>edit(line.id,{tax_name:e.target.value||null})}/>
            </label>
            <label>明細摘要
              <input disabled={locked||busy} value={line.memo||""} maxLength={1000} style={inputStyle}
                onChange={e=>edit(line.id,{memo:e.target.value||null})}/>
            </label>
          </Fragment>
        ))}
      </div>
    </details>
    <p>借方合計 {debit.toLocaleString("ja-JP")}円 ／ 貸方合計 {credit.toLocaleString("ja-JP")}円
      {Math.abs(debit-credit)>0.001&&<strong>（不一致のため確定不可）</strong>}</p>
    <p style={{fontSize:13}}>金額・日付・明細の追加削除はこの画面では変更できません。訂正が必要な場合は確定前に別途対応してください。</p>
    {journal.is_closed&&<p role="alert">締め済みの年度なので編集できません。</p>}
    {status!=="draft"&&<p>この仕訳は確定済みです。</p>}
    <div style={{display:"flex",gap:12,flexWrap:"wrap"}}>
      <button type="button" disabled={locked||busy} onClick={()=>submit("save")}>下書きを保存</button>
      <button type="button" disabled={locked||busy||Math.abs(debit-credit)>0.001}
        onClick={()=>submit("post")}>確認して確定する</button>
    </div>
    {message&&<p role="status">{message}</p>}
  </section>;
}
