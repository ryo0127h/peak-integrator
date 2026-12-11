// Peak Integrator の設定
// supabaseUrl と supabaseKey が空のままだと、ログインとクラウド保存は無効になり、暗号化ファイルの保存だけが使えます。
window.PI_CONFIG = {
  supabaseUrl: "",      // 例: "https://abcdefgh.supabase.co"  (Supabase の Project URL)
  supabaseKey: "",      // Publishable key (または anon key)。公開してよい鍵です。secret key / service_role key は絶対に書かないこと
  allowSignup: false,   // false: 管理者が Supabase でユーザーを追加する (研究室での試用)。true: 誰でも新規登録できる (一般公開)
};
