# MovieCrew on your phone

The studio can be installed on a phone like an app: its own icon, full
screen, no browser bars. It is still the studio running on your computer; the
phone is a window onto it, so the computer has to be on and the studio
running.

## What the phone needs

1. **A way to reach your computer.** By default the studio only answers on
   the computer itself.
2. **A secure (`https`) address.** Phones only install apps from secure
   addresses. Over a plain `http` address the pages still work, and you can
   add a home-screen shortcut, but it opens in the browser rather than as an
   app.

## Recommended: a private tunnel

A private network tool such as Tailscale gives your computer a secure address
that only your own devices can open. Install it on the computer and the
phone, then on the computer:

```bash
python -m moviecrew.portal        # the studio, as usual
tailscale serve --bg 8000         # a secure address for it, on your devices only
```

`tailscale serve` prints the address (`https://<computer>.<your-network>.ts.net`).
Open it in Chrome on the phone and choose **Install** when MovieCrew offers
it, or use the browser menu's **Add to Home screen**. On an iPhone, use
Safari's Share button, then **Add to Home Screen**.

(The Tailscale command is written from its documentation as remembered and
was not run while writing this guide; check `tailscale serve --help` if it
differs. It needs HTTPS certificates switched on for your Tailscale network.)

## An access code

Set `MOVIECREW_ACCESS_CODE` and the studio asks for that code before it
shows anything. A phone stays signed in for 30 days.

```bash
MOVIECREW_ACCESS_CODE='a-long-private-phrase' python -m moviecrew.portal
```

Use one whenever anyone but you could reach the address. The studio has no
accounts, and it can spend money through a connected provider. With a public
tunnel (a link anyone on the internet can open), a code is essential.

- At least 8 characters. Longer is better; after 8 wrong codes sign-in pauses
  for a few minutes.
- Programs send the code in an `X-MovieCrew-Access` header. The MCP server
  does this itself when the same variable is set where it runs.
- With a code set, a video provider cannot fetch files from the studio's own
  address (`MOVIECREW_PUBLIC_BASE_URL`); use a storage bucket for that.

## Same Wi-Fi, no tunnel

```bash
MOVIECREW_HOST=0.0.0.0 MOVIECREW_ACCESS_CODE='a-long-private-phrase' python -m moviecrew.portal
```

Then open `http://<your computer's address>:8000` on the phone. The studio
refuses to start this way without an access code. This address is not
secure, so the phone offers a shortcut, not a full install, and the code
travels over your Wi-Fi unencrypted: fine at home, not on shared Wi-Fi.

## What to expect

- **Good on a phone:** starting a film, the crew, cast and storyboard pages,
  generating and reviewing shots, watching the animatic and exports.
- **Better on a computer:** the timeline editor. It opens on a phone but its
  toolbar and panels are built for a wide screen.
- **Nothing is stored on the phone.** If the studio cannot be reached the app
  says so and offers to try again.
- **No notifications** when a video finishes; reopen the app to check.
