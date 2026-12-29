-- Sefaz DF: por qual certificado a empresa é baixada. 'escritorio' = certificado do escritório (procuração); 'proprio' = o da empresa.
alter table public.empresas add column if not exists acesso_df text not null default 'escritorio' check (acesso_df in ('escritorio', 'proprio'));
