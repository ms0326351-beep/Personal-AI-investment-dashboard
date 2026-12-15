import 'server-only';

/** Lexical transaction-boundary guard, not a PostgreSQL grammar parser.
 * PostgreSQL validates grammar inside the runner's transaction. Never split SQL
 * on semicolons inside strings, identifiers, comments or dollar-quoted bodies.
 * Returned heads are for inspection only; execution retains original SQL bytes.
 */
export function migrationStatementHeads(sql:string):string[][] {
  const statements:string[][]=[];let words:string[]=[],depth=0,i=0,hasContent=false;
  const fail=():never=>{throw Error('Unsafe or malformed migration SQL');};
  const finish=()=>{if(hasContent){if(depth!==0||!words.length)fail();statements.push(words);}words=[];hasContent=false;};
  while(i<sql.length){
    const c=sql[i],next=sql[i+1];
    if(/\s/.test(c)){i++;continue;}
    if(c==='-'&&next==='-'){i+=2;while(i<sql.length&&sql[i]!=='\n')i++;continue;}
    if(c==='/'&&next==='*'){
      i+=2;let nesting=1;
      while(i<sql.length&&nesting){if(sql[i]==='/'&&sql[i+1]==='*'){nesting++;i+=2;}else if(sql[i]==='*'&&sql[i+1]==='/'){nesting--;i+=2;}else i++;}
      if(nesting)fail();continue;
    }
    if(c==='*'&&next==='/')fail();
    if(c==='\\'||c==='\0')fail();
    if(c===';'&&depth===0){finish();i++;continue;}
    if(c==='$'){
      const delimiter=/^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i))?.[0];
      if(!delimiter)return fail();
      const end=sql.indexOf(delimiter,i+delimiter.length);if(end<0)fail();
      hasContent=true;i=end+delimiter.length;continue;
    }
    const escapeString=(c==='E'||c==='e')&&next==="'";
    if(c==="'"||c==='"'||escapeString){
      const quote=escapeString?"'":c;i+=escapeString?2:1;let closed=false,identifier='';
      while(i<sql.length){
        if(sql[i]===quote){if(sql[i+1]===quote){identifier+=quote;i+=2;continue;}i++;closed=true;break;}
        if(escapeString&&sql[i]==='\\'){if(i+1>=sql.length)fail();i+=2;}else{identifier+=sql[i];i++;}
      }
      if(!closed)fail();if(quote==='"')words.push(identifier.toUpperCase());hasContent=true;continue;
    }
    if(c==='(')depth++;
    if(c===')'&&--depth<0)fail();
    const word=/^[A-Za-z_][A-Za-z0-9_$]*/.exec(sql.slice(i))?.[0];
    if(word){words.push(word.toUpperCase());hasContent=true;i+=word.length;continue;}
    hasContent=true;i++;
  }
  finish();if(!statements.length)fail();return statements;
}

export function validateMigrationSql(sql:string):void {
  for(const words of migrationStatementHeads(sql)){
    const first=words[0];
    if(['BEGIN','COMMIT','ROLLBACK','END','ABORT','SAVEPOINT','RELEASE'].includes(first)||
      first==='START'&&words[1]==='TRANSACTION'||first==='PREPARE'&&words[1]==='TRANSACTION'){
      throw Error('Migration transaction control refused');
    }
    if(['SET','RESET'].includes(first)&&(words.includes('STANDARD_CONFORMING_STRINGS')||words.includes('TRANSACTION')||words[1]==='ALL')){
      throw Error('Migration session semantics refused');
    }
  }
}
