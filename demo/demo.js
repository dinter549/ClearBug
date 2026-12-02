// Deliberate teaching defects. No payment, storage or network calls.
let quantity=1;
const money=n=>new Intl.NumberFormat('ru-RU').format(n)+' ₽';
function render(){
 document.querySelector('#quantity').textContent=quantity;
 // BUG DEMO-01: an incorrect surcharge appears for multiple items.
 document.querySelector('#total').textContent=money(quantity*1200+(quantity>1?100:0));
}
document.querySelector('#plus').addEventListener('click',()=>{quantity++;render();});
document.querySelector('#minus').addEventListener('click',()=>{quantity=Math.max(1,quantity-1);render();});
document.querySelector('#checkout').addEventListener('click',()=>{
 // BUG DEMO-02: the order flow crashes instead of displaying success.
 throw new Error('DEMO-02: checkout confirmation unavailable');
});
document.querySelector('#reject').addEventListener('click',()=>{
 // Synthetic privacy marker in an error; collector must not read its text.
 Promise.reject(new Error('CB_ERROR_MARKER_123'));
});
document.querySelector('#reset').addEventListener('click',()=>location.reload());
