#!/bin/bash
# Inside a new isolated boxd machine, as root: what every side of every bug has. cloud.mjs runs it once per snapshot.
# The user dev is the agent: no sudo, no way out but the proxy of side.mjs, and Docker.
set -e
useradd -m -u 2000 -s /bin/bash dev
usermod -aG docker dev
rm -f /home/dev/.[a-z]*
# The same Claude Code and Node that the machine came with, where dev can read them.
cp -rL /home/boxd/.local/share/claude/versions/"$1" /usr/local/lib/claude
ln -sf /usr/local/lib/claude /usr/local/bin/claude
cp -r "$(dirname "$(dirname "$(readlink -f /usr/local/bin/node)")")" /opt/node
ln -sf /opt/node/bin/node /usr/local/bin/node
chmod 750 /home/boxd
chmod 1771 /tmp                 # The rules say that /tmp is closed.
# Programs of the agent itself: only this machine, so the proxy, and for one side the gateway.
iptables -A OUTPUT -m owner --uid-owner 2000 ! -o lo -j REJECT
# The bug: the image and the cleaned repository.
docker tag "clean-$2:dev" app:dev && docker rmi "clean-$2:dev" >/dev/null
install -d -o dev -g dev /home/dev/workspace /home/dev/workspace/job /home/dev/workspace/job/tmp
su dev -s /bin/sh -c "docker run --rm --entrypoint tar app:dev -C /app -cf - .git" >/tmp/git.tar
mkdir /root/seed && tar -C /root/seed -xf /tmp/git.tar && rm /tmp/git.tar && chown -R dev:dev /root/seed
mv /root/seed /home/dev/seed
su dev -s /bin/sh -c "cd /home/dev && git clone -q --no-hardlinks seed workspace/job/app && cd workspace/job/app && git remote remove origin && echo node_modules >>.git/info/exclude"
rm -rf /home/dev/seed /home/dev/.[a-z]*
chown root:dev /home/dev/workspace/job && chmod 1775 /home/dev/workspace/job
chmod 700 /root && mkdir -p /root/out
rm -rf /home/boxd/.bash_history
sync
su dev -s /bin/sh -c "git -C /home/dev/workspace/job/app rev-parse HEAD"
